import {
  MAX_BINARY_BYTES,
  base64ToUint8Array,
  fetchBinaryUrl,
  normalizeBinaryOutput,
  resolveBinaryInput,
  sniffMimeType,
  uint8ArrayToBase64,
  type FetchBinaryOptions,
} from './binary.js'
import { isRecord } from './config.js'
import {
  WorkersAIError,
  type ModelAdapter,
  type WorkersAIChatMessage,
  type WorkersAIChatRequest,
  type WorkersAIChatResult,
  type WorkersAIChatRole,
  type WorkersAIContentPart,
  type WorkersAIEmbedRequest,
  type WorkersAIFinishReason,
  type WorkersAIImageEditRequest,
  type WorkersAIImageRequest,
  type WorkersAISpeakRequest,
  type WorkersAIToolCall,
  type WorkersAITranscribeRequest,
  type WorkersAITranscribeSegment,
  type WorkersAIUsage,
} from './contract.js'
import { isWebSocketOnlyModel } from './presets.js'

const VALID_AURA_ENCODINGS = new Set([
  'mp3',
  'opus',
  'aac',
  'flac',
  'linear16',
  'mulaw',
  'alaw',
])

const CONTAINERLESS_AURA_ENCODINGS = new Set(['mp3', 'aac', 'flac'])
const WAV_COMPATIBLE_AURA_ENCODINGS = new Set(['linear16', 'mulaw', 'alaw'])

const ALLOWED_CHAT_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
])

/**
 * 判断模型在调用 `ai.run()` 时是否必须启用 `{ returnRawResponse: true }` 以获取原生二进制 `Response`。
 * - `tts-aura`（aura-1 / aura-2-en / aura-2-es）与 `@cf/leonardo/phoenix-1.0` 直接返回原始二进制流，必须启用。
 * - 返回 JSON（`{ image }` / `{ audio }`）的模型（flux-1-schnell、flux-2-*、lucid-origin、melotts）不可启用。
 */
export function shouldReturnRawResponse(adapter: ModelAdapter, modelId: string): boolean {
  if (adapter === 'tts-aura') return true
  if (adapter === 'image-sdxl' && modelId.trim().toLowerCase() === '@cf/leonardo/phoenix-1.0') {
    return true
  }
  return false
}

function pickFiniteNumber(...values: unknown[]): number | undefined {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) return v
  }
  return undefined
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)))
}

function mergeExtras(
  defaultParams: Record<string, unknown> | undefined,
  extraBody: Record<string, unknown> | undefined,
  blockedKeys: readonly string[],
): Record<string, unknown> {
  const blocked = new Set(blockedKeys)
  const out: Record<string, unknown> = {}
  for (const source of [defaultParams, extraBody]) {
    if (!source || !isRecord(source)) continue
    for (const [k, v] of Object.entries(source)) {
      if (blocked.has(k) || v === undefined) continue
      out[k] = v
    }
  }
  return out
}

function extensionForImageMime(mime: string): string {
  switch (mime) {
    case 'image/jpeg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    case 'image/gif':
      return 'gif'
    case 'image/avif':
      return 'avif'
    default:
      return 'png'
  }
}

function isFlux2KleinModel(modelId?: string): boolean {
  return typeof modelId === 'string' && modelId.toLowerCase().includes('flux-2-klein')
}

function buildFlux2MultipartPayload(
  form: FormData,
  extras: Record<string, unknown>,
  skipKeys: readonly string[],
): Record<string, unknown> {
  const skip = new Set(skipKeys)
  for (const [key, val] of Object.entries(extras)) {
    if (skip.has(key) || val === undefined || val === null) continue
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      form.append(key, String(val))
    }
  }
  const formResponse = new Response(form)
  const contentType = formResponse.headers.get('content-type') || 'multipart/form-data'
  return {
    multipart: {
      body: formResponse.body,
      contentType,
    },
  }
}

// ---------- Chat 适配 ----------

function padBase64(b64: string): string {
  const rem = b64.length % 4
  return rem === 0 ? b64 : b64.padEnd(b64.length + (4 - rem), '=')
}

function validateAndCanonicalizeImageDataUri(raw: string): string {
  const match = /^data:([^;,]+)(?:;[^;,]*)*;base64,([\s\S]*)$/i.exec(raw)
  if (!match) {
    throw new WorkersAIError('bad_request', '图片 Data URI 必须采用合法的 data:image/...;base64,... 格式')
  }
  const declaredMime = match[1]!.trim().toLowerCase()
  if (!ALLOWED_CHAT_IMAGE_MIMES.has(declaredMime)) {
    throw new WorkersAIError('bad_request', `不支持的图片 MIME 类型：${declaredMime}`)
  }
  const cleanB64 = match[2]!.replace(/\s+/g, '')
  const bytes = base64ToUint8Array(cleanB64, MAX_BINARY_BYTES, 'bad_request')
  if (bytes.byteLength === 0) {
    throw new WorkersAIError('bad_request', '图片 Base64 数据不能为空')
  }
  const sniffed = sniffMimeType(bytes, declaredMime)
  if (!ALLOWED_CHAT_IMAGE_MIMES.has(sniffed)) {
    throw new WorkersAIError('bad_request', `图片二进制内容格式不受支持：${sniffed}`)
  }
  return `data:${sniffed};base64,${padBase64(cleanB64)}`
}

async function convertMessageContent(
  parts: WorkersAIContentPart[],
  role: WorkersAIChatRole,
  fetchOptions: FetchBinaryOptions,
): Promise<string | Array<Record<string, unknown>>> {
  const hasNonText = parts.some((p) => p.type !== 'text')
  if (!hasNonText) {
    return parts
      .map((p) => (p.type === 'text' ? p.text : ''))
      .filter(Boolean)
      .join('\n')
  }

  const out: Array<Record<string, unknown>> = []
  for (const part of parts) {
    if (part.type === 'text') {
      out.push({ type: 'text', text: part.text })
      continue
    }
    if (part.type === 'image') {
      if (role !== 'user') {
        throw new WorkersAIError('bad_request', `仅 user 角色消息支持图片内容片段（当前角色：${role}）`)
      }
      const trimmedUrl = typeof part.url === 'string' ? part.url.trim() : ''
      const trimmedData = typeof part.data === 'string' ? part.data.trim() : ''
      let url: string | undefined
      if (trimmedUrl) {
        if (/^data:/i.test(trimmedUrl)) {
          url = validateAndCanonicalizeImageDataUri(trimmedUrl)
        } else {
          const fetched = await fetchBinaryUrl(trimmedUrl, fetchOptions)
          if (fetched.bytes.byteLength === 0) {
            throw new WorkersAIError('bad_response', '远程图片内容为空')
          }
          const headerMime =
            fetched.contentType && ALLOWED_CHAT_IMAGE_MIMES.has(fetched.contentType)
              ? fetched.contentType
              : ''
          const mime = sniffMimeType(fetched.bytes, headerMime || 'application/octet-stream')
          if (!ALLOWED_CHAT_IMAGE_MIMES.has(mime)) {
            throw new WorkersAIError('bad_request', `不支持的远程图片格式：${mime || fetched.contentType || 'unknown'}`)
          }
          url = `data:${mime};base64,${uint8ArrayToBase64(fetched.bytes)}`
        }
      } else if (trimmedData) {
        let declaredMime: string | undefined
        if (typeof part.media_type === 'string' && part.media_type.trim()) {
          const normalized = part.media_type.trim().toLowerCase()
          if (!ALLOWED_CHAT_IMAGE_MIMES.has(normalized)) {
            throw new WorkersAIError('bad_request', `不支持的图片 MIME 类型：${normalized}`)
          }
          declaredMime = normalized
        }
        if (/^data:/i.test(trimmedData)) {
          url = validateAndCanonicalizeImageDataUri(trimmedData)
        } else {
          const cleanB64 = trimmedData.replace(/\s+/g, '')
          const bytes = base64ToUint8Array(cleanB64, MAX_BINARY_BYTES, 'bad_request')
          if (bytes.byteLength === 0) {
            throw new WorkersAIError('bad_request', '图片 Base64 数据不能为空')
          }
          const mime = sniffMimeType(bytes, declaredMime ?? 'image/png')
          if (!ALLOWED_CHAT_IMAGE_MIMES.has(mime)) {
            throw new WorkersAIError('bad_request', `图片二进制内容格式不受支持：${mime}`)
          }
          url = `data:${mime};base64,${padBase64(cleanB64)}`
        }
      }
      if (!url) {
        throw new WorkersAIError('bad_request', '图片内容片段缺少 url 或 data')
      }
      // Workers AI 多模态对话仅支持 image_url.url（忽略 OpenAI 的 detail 字段）
      out.push({
        type: 'image_url',
        image_url: { url },
      })
      continue
    }
    throw new WorkersAIError(
      'unsupported',
      `Workers AI 对话接口暂不支持「${part.type}」多模态片段，请改用专用能力（如 transcribe）`,
    )
  }
  return out
}

function normalizeToolParameters(rawParams: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!isRecord(rawParams)) {
    return { type: 'object', properties: {} }
  }
  const copy: Record<string, unknown> = { ...rawParams }
  if (typeof copy['type'] !== 'string') {
    copy['type'] = 'object'
  }
  if (isRecord(rawParams['properties'])) {
    const normalizedProps: Record<string, unknown> = {}
    for (const [propKey, propSchema] of Object.entries(rawParams['properties'])) {
      if (isRecord(propSchema)) {
        normalizedProps[propKey] =
          typeof propSchema['description'] === 'string'
            ? { ...propSchema }
            : { ...propSchema, description: '' }
      } else {
        normalizedProps[propKey] = propSchema
      }
    }
    copy['properties'] = normalizedProps
  } else {
    copy['properties'] = {}
  }
  return copy
}

async function convertMessage(
  msg: WorkersAIChatMessage,
  fetchOptions: FetchBinaryOptions,
): Promise<Record<string, unknown>> {
  if (!isRecord(msg) || typeof msg.role !== 'string') {
    throw new WorkersAIError('bad_request', '对话消息格式无效，每条消息必须包含合法 role')
  }
  if (!['system', 'user', 'assistant', 'tool'].includes(msg.role)) {
    throw new WorkersAIError('bad_request', `不支持的消息角色：${String(msg.role)}`)
  }
  const role = msg.role as WorkersAIChatRole

  const out: Record<string, unknown> = { role }
  if (typeof msg.content === 'string') {
    out['content'] = msg.content
  } else if (Array.isArray(msg.content)) {
    out['content'] = await convertMessageContent(msg.content, role, fetchOptions)
  } else {
    // Cloudflare Workers AI 校验 schema 要求每条消息始终带有 content（含 assistant tool_calls 轮次）
    out['content'] = ''
  }

  if (role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    out['tool_calls'] = msg.tool_calls.map((tc, idx) => ({
      id: tc.id || `call_${idx + 1}`,
      type: 'function',
      function: {
        name: tc.name,
        arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}),
      },
    }))
  }

  if (role === 'tool') {
    const toolCallId = typeof msg.tool_call_id === 'string' ? msg.tool_call_id.trim() : ''
    if (!toolCallId) {
      throw new WorkersAIError('bad_request', 'role 为 tool 的消息必须提供非空的 tool_call_id')
    }
    out['tool_call_id'] = toolCallId
  }

  return out
}

export async function buildChatInput(
  req: WorkersAIChatRequest,
  defaultParams: Record<string, unknown> | undefined,
  fetchOptions: FetchBinaryOptions,
): Promise<Record<string, unknown>> {
  if (!Array.isArray(req.messages) || req.messages.length === 0) {
    throw new WorkersAIError('bad_request', 'messages 必须是非空数组')
  }

  const payload = mergeExtras(defaultParams, req.extra_body, ['messages', 'stream'])
  const messages: Record<string, unknown>[] = []
  for (const msg of req.messages) {
    messages.push(await convertMessage(msg, fetchOptions))
  }
  payload['messages'] = messages

  const temperature = pickFiniteNumber(req.temperature)
  if (temperature !== undefined) payload['temperature'] = temperature

  const maxTokens = pickFiniteNumber(req.max_tokens)
  if (maxTokens !== undefined) payload['max_tokens'] = Math.max(1, Math.floor(maxTokens))

  const topP = pickFiniteNumber(req.top_p)
  if (topP !== undefined) payload['top_p'] = topP

  if (req.json === true) {
    payload['response_format'] = { type: 'json_object' }
  }

  if (Array.isArray(req.tools) && req.tools.length > 0) {
    payload['tools'] = req.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: typeof tool.description === 'string' ? tool.description : '',
        parameters: normalizeToolParameters(tool.parameters),
      },
    }))
  }

  if (req.tool_choice !== undefined) {
    if (typeof req.tool_choice === 'string' && req.tool_choice.trim()) {
      payload['tool_choice'] = req.tool_choice.trim()
    } else if (isRecord(req.tool_choice) && typeof req.tool_choice['name'] === 'string' && req.tool_choice['name'].trim()) {
      payload['tool_choice'] = {
        type: 'function',
        function: { name: req.tool_choice['name'].trim() },
      }
    }
  }

  return payload
}

function normalizeArguments(rawArgs: unknown): string {
  if (typeof rawArgs === 'string') {
    return rawArgs.trim() ? rawArgs : '{}'
  }
  if (rawArgs === undefined || rawArgs === null) return '{}'
  try {
    return JSON.stringify(rawArgs)
  } catch {
    return '{}'
  }
}

function normalizeToolCalls(rawCalls: unknown): WorkersAIToolCall[] | undefined {
  if (!Array.isArray(rawCalls) || rawCalls.length === 0) return undefined
  const out: WorkersAIToolCall[] = []
  rawCalls.forEach((item, index) => {
    if (!isRecord(item)) return
    const fn = isRecord(item['function']) ? item['function'] : undefined
    const name =
      (fn && typeof fn['name'] === 'string' && fn['name']) ||
      (typeof item['name'] === 'string' && item['name']) ||
      ''
    if (!name) return
    const rawId = typeof item['id'] === 'string' && item['id'].trim() ? item['id'].trim() : `call_${index + 1}`
    const rawArgs = fn !== undefined ? fn['arguments'] : item['arguments']
    out.push({
      id: rawId,
      name,
      arguments: normalizeArguments(rawArgs),
    })
  })
  return out.length > 0 ? out : undefined
}

function normalizeFinishReason(raw: unknown, hasToolCalls: boolean): WorkersAIFinishReason | undefined {
  if (typeof raw === 'string' && raw.trim()) {
    const lower = raw.trim().toLowerCase()
    if (lower === 'stop' || lower === 'end_turn') return 'stop'
    if (lower === 'length' || lower === 'max_tokens') return 'length'
    if (lower === 'tool_calls' || lower === 'function_call') return 'tool_calls'
    if (lower === 'content_filter') return 'content_filter'
    return 'other'
  }
  return hasToolCalls ? 'tool_calls' : 'stop'
}

function normalizeUsage(raw: unknown): WorkersAIUsage | undefined {
  if (!isRecord(raw)) return undefined
  const input = pickFiniteNumber(raw['prompt_tokens'], raw['input_tokens'])
  const output = pickFiniteNumber(raw['completion_tokens'], raw['output_tokens'])
  const total = pickFiniteNumber(
    raw['total_tokens'],
    input !== undefined && output !== undefined ? input + output : undefined,
  )
  if (input === undefined && output === undefined && total === undefined) return undefined
  return {
    ...(input !== undefined ? { input_tokens: input } : {}),
    ...(output !== undefined ? { output_tokens: output } : {}),
    ...(total !== undefined ? { total_tokens: total } : {}),
  }
}

export function parseChatOutput(
  raw: unknown,
): Omit<WorkersAIChatResult, 'alias' | 'model' | 'latency_ms'> {
  if (typeof raw === 'string') {
    return {
      text: raw,
      finish_reason: 'stop',
    }
  }

  if (!isRecord(raw)) {
    throw new WorkersAIError('bad_response', '对话模型返回了非对象响应')
  }

  const usage = normalizeUsage(raw['usage'])

  // 1) OpenAI 兼容格式：{ choices: [{ message: { content, refusal?, reasoning_content?, tool_calls? }, finish_reason }], usage }
  if (Array.isArray(raw['choices']) && raw['choices'].length > 0) {
    const first = raw['choices'][0]
    if (!isRecord(first)) {
      throw new WorkersAIError('bad_response', '对话模型 choices[0] 格式无效')
    }
    const msg = isRecord(first['message']) ? first['message'] : {}
    let text = ''
    if (typeof msg['content'] === 'string') {
      text = msg['content']
    } else if (Array.isArray(msg['content'])) {
      text = msg['content']
        .filter((p): p is Record<string, unknown> => isRecord(p) && typeof p['text'] === 'string')
        .map((p) => p['text'] as string)
        .join('')
      if (!text) {
        text = msg['content']
          .filter((p): p is Record<string, unknown> => isRecord(p) && typeof p['refusal'] === 'string')
          .map((p) => p['refusal'] as string)
          .join('')
      }
    } else if (typeof first['text'] === 'string') {
      text = first['text']
    }
    if (!text && typeof msg['refusal'] === 'string' && msg['refusal'].trim()) {
      text = msg['refusal']
    }

    const reasoningRaw =
      typeof msg['reasoning_content'] === 'string'
        ? msg['reasoning_content']
        : typeof msg['reasoning'] === 'string'
          ? msg['reasoning']
          : undefined
    const reasoning = reasoningRaw && reasoningRaw.length > 0 ? reasoningRaw : undefined
    const toolCalls = normalizeToolCalls(msg['tool_calls'])
    const finishReason = normalizeFinishReason(first['finish_reason'], Boolean(toolCalls?.length))

    return {
      text,
      ...(reasoning ? { reasoning } : {}),
      ...(toolCalls ? { tool_calls: toolCalls } : {}),
      ...(finishReason ? { finish_reason: finishReason } : {}),
      ...(usage ? { usage } : {}),
    }
  }

  // 2) Cloudflare Workers AI Legacy 格式：{ response, tool_calls, usage }
  if ('response' in raw || 'tool_calls' in raw) {
    let text = ''
    if (typeof raw['response'] === 'string') {
      text = raw['response']
    } else if (raw['response'] !== null && raw['response'] !== undefined) {
      // 当 json 模式直接返回解析后的对象时，序列化回 JSON 文本
      text = JSON.stringify(raw['response'])
    }
    const toolCalls = normalizeToolCalls(raw['tool_calls'])
    const finishReason = normalizeFinishReason(raw['finish_reason'], Boolean(toolCalls?.length))
    return {
      text,
      ...(toolCalls ? { tool_calls: toolCalls } : {}),
      ...(finishReason ? { finish_reason: finishReason } : {}),
      ...(usage ? { usage } : {}),
    }
  }

  throw new WorkersAIError('bad_response', '对话模型返回了未知响应结构（缺少 choices 或 response 字段）')
}

// ---------- 文生图适配 ----------

export function buildImageInput(
  adapter: ModelAdapter,
  req: WorkersAIImageRequest,
  defaultParams?: Record<string, unknown>,
  modelId?: string,
): Record<string, unknown> {
  const prompt = typeof req.prompt === 'string' ? req.prompt.trim() : ''
  if (!prompt) {
    throw new WorkersAIError('bad_request', '生图提示词 prompt 不能为空')
  }

  // FLUX.1 schnell 严格仅接受 { prompt, steps? }（steps 范围 1–8）
  if (adapter === 'image-flux') {
    const extras = mergeExtras(defaultParams, req.extra_body, [
      'prompt',
      'width',
      'height',
      'seed',
      'negative_prompt',
      'guidance',
      'num_steps',
    ])
    const steps = pickFiniteNumber(
      req.steps,
      extras['steps'],
      defaultParams?.['steps'],
      defaultParams?.['num_steps'],
    )
    delete extras['steps']
    return {
      ...extras,
      prompt,
      ...(steps !== undefined ? { steps: clampInt(steps, 1, 8) } : {}),
    }
  }

  // FLUX.2 系列（flux-2-klein-9b / flux-2-klein-4b / flux-2-dev）：multipart FormData
  if (adapter === 'image-flux2') {
    const extras = mergeExtras(defaultParams, req.extra_body, ['prompt', 'input_image_0'])
    const form = new FormData()
    form.append('prompt', prompt)

    const width = pickFiniteNumber(req.width, extras['width'])
    const height = pickFiniteNumber(req.height, extras['height'])
    const seed = pickFiniteNumber(req.seed, extras['seed'])
    const steps = pickFiniteNumber(req.steps, extras['steps'], extras['num_steps'])
    const guidance = pickFiniteNumber(req.guidance, extras['guidance'])

    if (width !== undefined) form.append('width', String(Math.floor(width)))
    if (height !== undefined) form.append('height', String(Math.floor(height)))
    if (seed !== undefined) form.append('seed', String(Math.floor(seed)))
    if (!isFlux2KleinModel(modelId)) {
      if (steps !== undefined) form.append('steps', String(clampInt(steps, 1, 50)))
      if (guidance !== undefined) form.append('guidance', String(guidance))
    }

    return buildFlux2MultipartPayload(form, extras, [
      'prompt',
      'width',
      'height',
      'seed',
      'steps',
      'num_steps',
      'guidance',
      'negative_prompt',
    ])
  }

  // SDXL / Leonardo（phoenix-1.0 [1–50] / lucid-origin [1–40] 且无 negative_prompt / 通用 SDXL [1–20]）
  const lowerModel = typeof modelId === 'string' ? modelId.trim().toLowerCase() : ''
  const isLucidOrigin = lowerModel === '@cf/leonardo/lucid-origin'
  const isPhoenix = lowerModel === '@cf/leonardo/phoenix-1.0'
  const maxSteps = isPhoenix ? 50 : isLucidOrigin ? 40 : 20

  const payload = mergeExtras(
    defaultParams,
    req.extra_body,
    isLucidOrigin ? ['prompt', 'negative_prompt'] : ['prompt'],
  )
  payload['prompt'] = prompt

  const width = pickFiniteNumber(req.width)
  const height = pickFiniteNumber(req.height)
  const seed = pickFiniteNumber(req.seed)
  if (width !== undefined) payload['width'] = Math.floor(width)
  if (height !== undefined) payload['height'] = Math.floor(height)
  if (seed !== undefined) payload['seed'] = Math.floor(seed)

  const numSteps = pickFiniteNumber(req.steps, payload['num_steps'], payload['steps'])
  delete payload['steps']
  if (numSteps !== undefined) payload['num_steps'] = clampInt(numSteps, 1, maxSteps)
  if (!isLucidOrigin && typeof req.negative_prompt === 'string' && req.negative_prompt.trim()) {
    payload['negative_prompt'] = req.negative_prompt.trim()
  }
  const guidance = pickFiniteNumber(req.guidance)
  if (guidance !== undefined) payload['guidance'] = guidance

  return payload
}

export async function parseImageOutput(raw: unknown, opts?: { signal?: AbortSignal }) {
  return normalizeBinaryOutput(raw, {
    jsonFields: ['image'],
    fallbackMime: 'image/png',
    ...(opts?.signal ? { signal: opts.signal } : {}),
  })
}

// ---------- 改图 / 局部重绘适配 ----------

export async function buildImageEditInput(
  adapter: ModelAdapter,
  req: WorkersAIImageEditRequest,
  defaultParams: Record<string, unknown> | undefined,
  fetchOptions: FetchBinaryOptions,
  modelId?: string,
): Promise<Record<string, unknown>> {
  const prompt = typeof req.prompt === 'string' ? req.prompt.trim() : ''
  if (!prompt) {
    throw new WorkersAIError('bad_request', '改图提示词 prompt 不能为空')
  }
  if (req.image === undefined || req.image === null) {
    throw new WorkersAIError('bad_request', '改图请求缺少输入图片 image')
  }

  if (adapter === 'edit-flux2') {
    if (req.mask !== undefined) {
      throw new WorkersAIError(
        'unsupported',
        'FLUX.2 模型不支持 mask 遮罩局部重绘，请省略 mask 使用自然语言描述编辑需求，或改用支持 inpainting 的模型',
      )
    }
    const image = await resolveBinaryInput(req.image, fetchOptions)
    const fallbackMime =
      image.contentType && image.contentType.startsWith('image/') ? image.contentType : 'image/png'
    const mime = sniffMimeType(image.bytes, fallbackMime)
    const ext = extensionForImageMime(mime)

    const extras = mergeExtras(defaultParams, req.extra_body, [
      'prompt',
      'image',
      'image_b64',
      'mask',
      'input_image_0',
    ])
    const form = new FormData()
    form.append('prompt', prompt)
    form.append('input_image_0', new Blob([new Uint8Array(image.bytes)], { type: mime }), `input_image_0.${ext}`)

    const width = pickFiniteNumber(req.width, extras['width'])
    const height = pickFiniteNumber(req.height, extras['height'])
    const seed = pickFiniteNumber(req.seed, extras['seed'])
    const steps = pickFiniteNumber(req.steps, extras['steps'], extras['num_steps'])
    const guidance = pickFiniteNumber(req.guidance, extras['guidance'])

    if (width !== undefined) form.append('width', String(Math.floor(width)))
    if (height !== undefined) form.append('height', String(Math.floor(height)))
    if (seed !== undefined) form.append('seed', String(Math.floor(seed)))
    if (!isFlux2KleinModel(modelId)) {
      if (steps !== undefined) form.append('steps', String(clampInt(steps, 1, 50)))
      if (guidance !== undefined) form.append('guidance', String(guidance))
    }

    return buildFlux2MultipartPayload(form, extras, [
      'prompt',
      'width',
      'height',
      'seed',
      'steps',
      'num_steps',
      'guidance',
      'strength',
      'negative_prompt',
    ])
  }

  const image = await resolveBinaryInput(req.image, fetchOptions)
  const mask = req.mask !== undefined ? await resolveBinaryInput(req.mask, fetchOptions) : undefined

  if (adapter === 'edit-inpainting' && !mask) {
    throw new WorkersAIError('bad_request', '局部重绘模型（inpainting）必须提供 mask 遮罩图')
  }

  const payload = mergeExtras(defaultParams, req.extra_body, ['prompt', 'image', 'image_b64', 'mask'])
  payload['prompt'] = prompt

  if (adapter === 'edit-inpainting') {
    payload['image'] = Array.from(image.bytes)
    if (mask) payload['mask'] = Array.from(mask.bytes)
  } else {
    // 兼容 edit-img2img 与 edit-b64：优先传 image_b64 避免大体积 JSON 整数数组开销
    payload['image_b64'] = image.base64
    if (mask) payload['mask'] = Array.from(mask.bytes)
  }

  if (typeof req.negative_prompt === 'string' && req.negative_prompt.trim()) {
    payload['negative_prompt'] = req.negative_prompt.trim()
  }
  const strength = pickFiniteNumber(req.strength)
  if (strength !== undefined) payload['strength'] = strength
  const numSteps = pickFiniteNumber(req.steps, payload['num_steps'], payload['steps'])
  delete payload['steps']
  if (numSteps !== undefined) payload['num_steps'] = clampInt(numSteps, 1, 20)
  const guidance = pickFiniteNumber(req.guidance)
  if (guidance !== undefined) payload['guidance'] = guidance
  const width = pickFiniteNumber(req.width)
  const height = pickFiniteNumber(req.height)
  const seed = pickFiniteNumber(req.seed)
  if (width !== undefined) payload['width'] = Math.floor(width)
  if (height !== undefined) payload['height'] = Math.floor(height)
  if (seed !== undefined) payload['seed'] = Math.floor(seed)

  return payload
}

// ---------- 语音识别 (STT) 适配 ----------

export async function buildSttInput(
  adapter: ModelAdapter,
  req: WorkersAITranscribeRequest,
  defaultParams: Record<string, unknown> | undefined,
  fetchOptions: FetchBinaryOptions,
  modelId?: string,
): Promise<Record<string, unknown>> {
  if (modelId && isWebSocketOnlyModel(modelId)) {
    throw new WorkersAIError(
      'unsupported',
      '模型 @cf/deepgram/flux 仅支持 WebSocket 实时流式识别，不支持同步 transcribe()，请改用 whisper-turbo 或 nova-3',
      { model: modelId },
    )
  }
  if (req.audio === undefined || req.audio === null) {
    throw new WorkersAIError('bad_request', '语音识别请求缺少音频输入 audio')
  }

  const audio = await resolveBinaryInput(req.audio, fetchOptions)
  const payload = mergeExtras(defaultParams, req.extra_body, ['audio'])

  if (adapter === 'stt-deepgram') {
    const fallbackMime =
      audio.contentType && audio.contentType.startsWith('audio/') ? audio.contentType : 'audio/mpeg'
    const contentType = sniffMimeType(audio.bytes, fallbackMime)
    const body = new Response(new Uint8Array(audio.bytes)).body
    if (!body) {
      throw new WorkersAIError('bad_request', '无法为 Deepgram 音频构建可读流')
    }
    payload['audio'] = { body, contentType }
    if (typeof req.language === 'string' && req.language.trim()) {
      payload['language'] = req.language.trim()
      delete payload['detect_language']
    } else if (typeof payload['language'] === 'string' && payload['language'].trim()) {
      payload['language'] = payload['language'].trim()
      delete payload['detect_language']
    } else if (payload['language'] === undefined && payload['detect_language'] === undefined) {
      payload['detect_language'] = true
    }
    return payload
  }

  if (adapter === 'stt-whisper-b64') {
    payload['audio'] = audio.base64
    if (typeof req.vad_filter === 'boolean') payload['vad_filter'] = req.vad_filter
    if (typeof req.language === 'string' && req.language.trim()) {
      payload['language'] = req.language.trim()
    }
    const initialPrompt = req.initial_prompt ?? req.prompt
    if (typeof initialPrompt === 'string' && initialPrompt.trim()) {
      payload['initial_prompt'] = initialPrompt.trim()
    }
    return payload
  }

  // stt-whisper-bytes（@cf/openai/whisper 仅接受 { audio: number[] }）
  delete payload['language']
  delete payload['initial_prompt']
  delete payload['vad_filter']
  payload['audio'] = Array.from(audio.bytes)
  return payload
}

export function parseSttOutput(raw: unknown): {
  text: string
  language?: string
  word_count?: number
  segments?: WorkersAITranscribeSegment[]
} {
  if (!isRecord(raw)) {
    throw new WorkersAIError('bad_response', '语音识别模型返回了非对象响应')
  }

  // 1) Whisper 格式：{ text, transcription_info?, segments?, word_count? }
  if (typeof raw['text'] === 'string') {
    const info = isRecord(raw['transcription_info']) ? raw['transcription_info'] : undefined
    const language =
      (typeof raw['language'] === 'string' && raw['language'].trim()) ||
      (info && typeof info['language'] === 'string' && info['language'].trim()) ||
      undefined
    const wordCount = pickFiniteNumber(raw['word_count'])

    let segments: WorkersAITranscribeSegment[] | undefined
    if (Array.isArray(raw['segments'])) {
      const parsed: WorkersAITranscribeSegment[] = []
      for (const seg of raw['segments']) {
        if (!isRecord(seg) || typeof seg['text'] !== 'string') continue
        const id = pickFiniteNumber(seg['id'])
        const start = pickFiniteNumber(seg['start'])
        const end = pickFiniteNumber(seg['end'])
        parsed.push({
          ...(id !== undefined ? { id } : {}),
          ...(start !== undefined ? { start } : {}),
          ...(end !== undefined ? { end } : {}),
          text: seg['text'],
        })
      }
      if (parsed.length > 0) segments = parsed
    }

    return {
      text: raw['text'],
      ...(language ? { language } : {}),
      ...(wordCount !== undefined ? { word_count: wordCount } : {}),
      ...(segments ? { segments } : {}),
    }
  }

  // 2) Deepgram Nova 3 格式：{ results: { channels: [{ detected_language?, alternatives: [{ transcript, words? }] }] } }
  if (isRecord(raw['results']) && Array.isArray(raw['results']['channels'])) {
    const channels = raw['results']['channels']
    if (channels.length === 0) {
      return { text: '' }
    }
    const firstChannel = channels[0]
    if (isRecord(firstChannel)) {
      const language =
        typeof firstChannel['detected_language'] === 'string' && firstChannel['detected_language'].trim()
          ? firstChannel['detected_language'].trim()
          : undefined
      if (!Array.isArray(firstChannel['alternatives']) || firstChannel['alternatives'].length === 0) {
        return {
          text: '',
          ...(language ? { language } : {}),
        }
      }
      const firstAlt = firstChannel['alternatives'][0]
      if (isRecord(firstAlt)) {
        const transcript = typeof firstAlt['transcript'] === 'string' ? firstAlt['transcript'] : ''
        const wordCount = Array.isArray(firstAlt['words']) ? firstAlt['words'].length : undefined
        return {
          text: transcript,
          ...(language ? { language } : {}),
          ...(wordCount !== undefined ? { word_count: wordCount } : {}),
        }
      }
    }
  }

  throw new WorkersAIError('bad_response', '语音识别模型返回了无效响应（缺少 text 或 results.channels 字段）')
}

// ---------- 语音合成 (TTS) 适配 ----------

export function buildTtsInput(
  adapter: ModelAdapter,
  req: WorkersAISpeakRequest,
  defaultParams?: Record<string, unknown>,
): Record<string, unknown> {
  const text = typeof req.text === 'string' ? req.text.trim() : ''
  if (!text) {
    throw new WorkersAIError('bad_request', '语音合成文本 text 不能为空')
  }

  if (adapter === 'tts-aura') {
    const payload = mergeExtras(defaultParams, req.extra_body, ['text'])
    payload['text'] = text
    const speaker = req.speaker ?? req.voice
    if (typeof speaker === 'string' && speaker.trim()) {
      payload['speaker'] = speaker.trim()
    }

    const rawEncoding =
      typeof req.encoding === 'string' && req.encoding.trim()
        ? req.encoding.trim().toLowerCase()
        : typeof payload['encoding'] === 'string' && payload['encoding'].trim()
          ? payload['encoding'].trim().toLowerCase()
          : ''

    if (rawEncoding) {
      if (rawEncoding === 'wav') {
        payload['encoding'] = 'linear16'
        payload['container'] = 'wav'
      } else if (rawEncoding === 'pcm') {
        payload['encoding'] = 'linear16'
        payload['container'] = 'none'
      } else if (rawEncoding === 'ogg') {
        payload['encoding'] = 'opus'
        payload['container'] = 'ogg'
      } else if (VALID_AURA_ENCODINGS.has(rawEncoding)) {
        payload['encoding'] = rawEncoding
      } else {
        throw new WorkersAIError(
          'bad_request',
          `Deepgram Aura 不支持音频编码「${rawEncoding}」，可选值：mp3 / wav / pcm / ogg / opus / aac / flac / linear16 / mulaw / alaw`,
        )
      }
    }

    // 按 encoding 与 container 的官方兼容矩阵清理冲突的继承 container：
    // wav 仅兼容 linear16/mulaw/alaw；ogg 仅兼容 opus；mp3/aac/flac 无容器
    const finalEncoding = typeof payload['encoding'] === 'string' ? payload['encoding'].trim().toLowerCase() : ''
    const rawContainer = typeof payload['container'] === 'string' ? payload['container'].trim().toLowerCase() : ''
    if (finalEncoding) {
      if (CONTAINERLESS_AURA_ENCODINGS.has(finalEncoding)) {
        delete payload['container']
      } else if (finalEncoding === 'opus') {
        if (rawContainer && rawContainer !== 'ogg' && rawContainer !== 'none') {
          delete payload['container']
        } else if (rawContainer) {
          payload['container'] = rawContainer
        } else if (payload['container'] !== undefined) {
          delete payload['container']
        }
      } else if (WAV_COMPATIBLE_AURA_ENCODINGS.has(finalEncoding)) {
        if (rawContainer && rawContainer !== 'wav' && rawContainer !== 'none') {
          delete payload['container']
        } else if (rawContainer) {
          payload['container'] = rawContainer
        } else if (payload['container'] !== undefined) {
          delete payload['container']
        }
      }
    }
    return payload
  }

  // 兼容 MeloTTS（自定义模型）：{ prompt, lang? }
  const payload = mergeExtras(defaultParams, req.extra_body, ['prompt'])
  payload['prompt'] = text
  if (typeof req.lang === 'string' && req.lang.trim()) {
    payload['lang'] = req.lang.trim()
  } else if (typeof payload['lang'] !== 'string') {
    payload['lang'] = 'zh'
  }
  return payload
}

export function resolveTtsFallbackMime(
  adapter: ModelAdapter,
  payload: Record<string, unknown>,
): string {
  if (adapter !== 'tts-aura') return 'audio/mpeg'
  const container = typeof payload['container'] === 'string' ? payload['container'].toLowerCase() : ''
  const encoding = typeof payload['encoding'] === 'string' ? payload['encoding'].toLowerCase() : ''
  if (container === 'wav') return 'audio/wav'
  if (container === 'ogg') return 'audio/ogg'
  switch (encoding) {
    case 'mp3':
      return 'audio/mpeg'
    case 'opus':
      return 'audio/opus'
    case 'aac':
      return 'audio/aac'
    case 'flac':
      return 'audio/flac'
    case 'linear16':
      return 'audio/pcm'
    case 'mulaw':
    case 'alaw':
      return 'audio/basic'
    default:
      return 'audio/mpeg'
  }
}

export async function parseTtsOutput(
  raw: unknown,
  fallbackMime = 'audio/mpeg',
  opts?: { signal?: AbortSignal },
) {
  return normalizeBinaryOutput(raw, {
    jsonFields: ['audio'],
    fallbackMime,
    ...(opts?.signal ? { signal: opts.signal } : {}),
  })
}

// ---------- 向量嵌入适配 ----------

export function buildEmbedInput(
  req: WorkersAIEmbedRequest,
  defaultParams?: Record<string, unknown>,
): Record<string, unknown> {
  if (typeof req.text === 'string') {
    if (!req.text.trim()) throw new WorkersAIError('bad_request', '向量化文本 text 不能为空')
  } else if (Array.isArray(req.text)) {
    if (req.text.length === 0 || req.text.some((t) => typeof t !== 'string' || !t.trim())) {
      throw new WorkersAIError('bad_request', '向量化文本数组不能为空，且每项须为非空字符串')
    }
  } else {
    throw new WorkersAIError('bad_request', 'text 必须是字符串或字符串数组')
  }

  const payload = mergeExtras(defaultParams, req.extra_body, ['text'])
  payload['text'] = req.text
  return payload
}

export function parseEmbedOutput(raw: unknown): { vectors: number[][]; dimensions: number } {
  if (!isRecord(raw)) {
    throw new WorkersAIError('bad_response', '向量模型返回了非对象响应')
  }
  const candidate = Array.isArray(raw['data'])
    ? raw['data']
    : Array.isArray(raw['embeddings'])
      ? raw['embeddings']
      : undefined

  if (!candidate || candidate.length === 0) {
    throw new WorkersAIError('bad_response', '向量模型返回缺少 data 数组')
  }

  const vectors: number[][] = []
  for (const row of candidate) {
    if (!Array.isArray(row) || row.length === 0 || !row.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      throw new WorkersAIError('bad_response', '向量数据项格式无效')
    }
    vectors.push(row)
  }

  return {
    vectors,
    dimensions: vectors[0]!.length,
  }
}

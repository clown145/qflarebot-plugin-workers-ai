import {
  fetchBinaryUrl,
  normalizeBinaryOutput,
  resolveBinaryInput,
  sniffMimeType,
  stripDataUri,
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

async function convertMessageContent(
  parts: WorkersAIContentPart[],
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
      let url: string | undefined
      if (part.url) {
        const trimmed = part.url.trim()
        if (trimmed.startsWith('data:')) {
          url = trimmed
        } else {
          const fetched = await fetchBinaryUrl(trimmed, fetchOptions)
          if (fetched.bytes.byteLength === 0) {
            throw new WorkersAIError('bad_response', '远程图片内容为空')
          }
          const fallbackMime =
            fetched.contentType && fetched.contentType.startsWith('image/')
              ? fetched.contentType
              : 'image/png'
          const mime = sniffMimeType(fetched.bytes, fallbackMime)
          url = `data:${mime};base64,${uint8ArrayToBase64(fetched.bytes)}`
        }
      } else if (part.data) {
        const { base64, contentType } = stripDataUri(part.data)
        if (!base64) {
          throw new WorkersAIError('bad_request', '图片 Base64 数据不能为空')
        }
        const mime = part.media_type?.trim() || contentType || 'image/png'
        url = `data:${mime};base64,${base64}`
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

  const out: Record<string, unknown> = { role: msg.role }
  if (typeof msg.content === 'string') {
    out['content'] = msg.content
  } else if (Array.isArray(msg.content)) {
    out['content'] = await convertMessageContent(msg.content, fetchOptions)
  } else {
    // Cloudflare Workers AI 校验 schema 要求每条消息始终带有 content（含 assistant tool_calls 轮次）
    out['content'] = ''
  }

  if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    out['tool_calls'] = msg.tool_calls.map((tc, idx) => ({
      id: tc.id || `call_${idx + 1}`,
      type: 'function',
      function: {
        name: tc.name,
        arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}),
      },
    }))
  }

  if (msg.role === 'tool' && typeof msg.tool_call_id === 'string' && msg.tool_call_id) {
    out['tool_call_id'] = msg.tool_call_id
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
        parameters: tool.parameters ?? { type: 'object', properties: {} },
      },
    }))
  }

  if (req.tool_choice !== undefined) {
    if (typeof req.tool_choice === 'string') {
      payload['tool_choice'] = req.tool_choice
    } else if (isRecord(req.tool_choice) && typeof req.tool_choice['name'] === 'string') {
      payload['tool_choice'] = {
        type: 'function',
        function: { name: req.tool_choice['name'] },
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
  if (!isRecord(raw)) {
    throw new WorkersAIError('bad_response', '对话模型返回了非对象响应')
  }

  const usage = normalizeUsage(raw['usage'])

  // 1) OpenAI 兼容格式：{ choices: [{ message: { content, reasoning_content?, tool_calls? }, finish_reason }], usage }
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
    } else if (typeof first['text'] === 'string') {
      text = first['text']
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

  // SDXL / Leonardo（num_steps 限制 [1, 20]）
  const payload = mergeExtras(defaultParams, req.extra_body, ['prompt'])
  payload['prompt'] = prompt

  const width = pickFiniteNumber(req.width)
  const height = pickFiniteNumber(req.height)
  const seed = pickFiniteNumber(req.seed)
  if (width !== undefined) payload['width'] = Math.floor(width)
  if (height !== undefined) payload['height'] = Math.floor(height)
  if (seed !== undefined) payload['seed'] = Math.floor(seed)

  const numSteps = pickFiniteNumber(req.steps, payload['num_steps'], payload['steps'])
  delete payload['steps']
  if (numSteps !== undefined) payload['num_steps'] = clampInt(numSteps, 1, 20)
  if (typeof req.negative_prompt === 'string' && req.negative_prompt.trim()) {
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
  if (modelId?.toLowerCase() === '@cf/deepgram/flux') {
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
    payload['audio'] = { body, contentType }
    if (typeof req.language === 'string' && req.language.trim()) {
      payload['language'] = req.language.trim()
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
    const firstChannel = raw['results']['channels'][0]
    if (isRecord(firstChannel) && Array.isArray(firstChannel['alternatives'])) {
      const firstAlt = firstChannel['alternatives'][0]
      if (isRecord(firstAlt) && typeof firstAlt['transcript'] === 'string') {
        const language =
          typeof firstChannel['detected_language'] === 'string' && firstChannel['detected_language'].trim()
            ? firstChannel['detected_language'].trim()
            : undefined
        const wordCount = Array.isArray(firstAlt['words']) ? firstAlt['words'].length : undefined
        return {
          text: firstAlt['transcript'],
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
        if (CONTAINERLESS_AURA_ENCODINGS.has(rawEncoding)) {
          delete payload['container']
        }
      } else {
        throw new WorkersAIError(
          'bad_request',
          `Deepgram Aura 不支持音频编码「${rawEncoding}」，可选值：mp3 / wav / pcm / ogg / opus / aac / flac / linear16 / mulaw / alaw`,
        )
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

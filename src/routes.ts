import type { Route, RouteInput } from '@qqbot/sdk'
import { readStreamLimited } from './binary.js'
import {
  CONFIG_LIMITS,
  isModelCategory,
  isRecord,
  loadConfig,
  normalizeConfig,
  resetConfig,
  saveConfig,
  validateConfig,
  type ConfigIssue,
  type StoredConfig,
} from './config.js'
import {
  MODEL_CATEGORIES,
  WorkersAIError,
  type ModelCategory,
  type WorkersAIModelInfo,
} from './contract.js'
import { PAGE_HTML } from './page.js'
import { ADAPTER_LABELS, CATEGORY_META, MODEL_PRESETS } from './presets.js'
import {
  buildStatusFromConfig,
  createWorkersAIService,
  listModelsFromConfig,
  type WorkersAIServiceOptions,
} from './service.js'

class RouteHttpError extends Error {
  readonly status: number
  readonly payload?: Record<string, unknown>

  constructor(status: number, message: string, payload?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.payload = payload
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

function statusForError(err: WorkersAIError): number {
  switch (err.code) {
    case 'unbound':
    case 'disabled':
      return 503
    case 'timeout':
      return 504
    case 'bad_request':
    case 'unknown_model':
    case 'unsupported':
    case 'ssrf_blocked':
      return 400
    case 'upstream':
    case 'bad_response':
      return 502
  }
}

async function readJsonBody(request: Request, maxBytes = CONFIG_LIMITS.maxBodyBytes): Promise<Record<string, unknown>> {
  const contentLength = request.headers.get('content-length')
  if (contentLength) {
    const declared = Number(contentLength)
    if (Number.isFinite(declared) && declared > maxBytes) {
      void request.body?.cancel().catch(() => {})
      throw new RouteHttpError(413, `请求体过大（上限 ${Math.round(maxBytes / 1024)} KB）`)
    }
  }

  let bytes: Uint8Array
  if (request.body) {
    try {
      bytes = await readStreamLimited(request.body, maxBytes, 'bad_request')
    } catch (err) {
      if (err instanceof WorkersAIError && err.code === 'bad_request') {
        throw new RouteHttpError(413, `请求体过大（上限 ${Math.round(maxBytes / 1024)} KB）`)
      }
      throw err
    }
  } else {
    const buf = new Uint8Array(await request.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      throw new RouteHttpError(413, `请求体过大（上限 ${Math.round(maxBytes / 1024)} KB）`)
    }
    bytes = buf
  }

  const raw = new TextDecoder().decode(bytes)
  if (!raw.trim()) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RouteHttpError(400, '请求体不是合法的 JSON')
  }
  if (!isRecord(parsed)) {
    throw new RouteHttpError(400, '请求体必须是 JSON 对象')
  }
  return parsed
}

function groupModelsByCategory(models: WorkersAIModelInfo[]): Record<ModelCategory, WorkersAIModelInfo[]> {
  const grouped = {} as Record<ModelCategory, WorkersAIModelInfo[]>
  for (const cat of MODEL_CATEGORIES) grouped[cat] = []
  for (const m of models) grouped[m.category].push(m)
  return grouped
}

function handle(
  fn: (input: RouteInput<unknown>) => Promise<Response>,
): (input: RouteInput<unknown>) => Promise<Response> {
  return async (input) => {
    try {
      return await fn(input)
    } catch (err) {
      if (err instanceof RouteHttpError) {
        return jsonResponse(err.payload ?? { ok: false, error: err.message }, err.status)
      }
      if (err instanceof WorkersAIError) {
        return jsonResponse(
          {
            ok: false,
            error: err.message,
            code: err.code,
            ...(err.model ? { model: err.model } : {}),
            ...(err.alias ? { alias: err.alias } : {}),
          },
          statusForError(err),
        )
      }
      input.ctx.logger.error('workers-ai.route', {
        error: err instanceof Error ? err.message : String(err),
      })
      return jsonResponse({ ok: false, error: '服务器内部错误' }, 500)
    }
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function extractConfigDraft(body: Record<string, unknown>): StoredConfig {
  const candidate = isRecord(body['config']) ? body['config'] : body
  if (!Array.isArray(candidate['models'])) {
    throw new RouteHttpError(400, 'config.models 必须是数组')
  }
  for (let i = 0; i < candidate['models'].length; i += 1) {
    if (!isRecord(candidate['models'][i])) {
      throw new RouteHttpError(400, `第 ${i + 1} 个模型项必须是对象`)
    }
  }
  return normalizeConfig(candidate)
}

export function createRoutes(options: WorkersAIServiceOptions = {}): Route[] {
  return [
    {
      method: 'GET',
      path: '/ui/*',
      auth: 'admin',
      handler: async () =>
        new Response(PAGE_HTML, {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
          },
        }),
    },
    {
      method: 'GET',
      path: '/api/state',
      auth: 'admin',
      handler: handle(async ({ ctx }) => {
        const loaded = await loadConfig(ctx)
        const status = buildStatusFromConfig(loaded.config, Boolean(ctx.ai))
        const enabledModels = listModelsFromConfig(loaded.config)
        return jsonResponse({
          ok: true,
          plugin: { name: ctx.plugin.name, version: ctx.plugin.version },
          status,
          config: loaded.config,
          stored: loaded.stored,
          corrupt: loaded.corrupt,
          presets: MODEL_PRESETS,
          categories: CATEGORY_META,
          adapters: ADAPTER_LABELS,
          limits: CONFIG_LIMITS,
          modelsByCategory: groupModelsByCategory(enabledModels),
        })
      }),
    },
    {
      method: 'GET',
      path: '/api/catalog',
      auth: 'admin',
      handler: handle(async ({ ctx, request }) => {
        const url = new URL(request.url)
        const rawCategory = url.searchParams.get('category')?.trim()
        let category: ModelCategory | undefined
        if (rawCategory && rawCategory !== 'all') {
          if (!isModelCategory(rawCategory)) {
            throw new RouteHttpError(400, `无效的模型类别：${rawCategory}`)
          }
          category = rawCategory
        }
        const search = url.searchParams.get('search')?.trim() || undefined
        const hideExpParam = url.searchParams.get('hideExperimental')?.trim().toLowerCase()
        const hideExperimental = hideExpParam === 'true' || hideExpParam === '1'
        const includeDepParam = url.searchParams.get('includeDeprecated')?.trim().toLowerCase()
        const includeDeprecated = includeDepParam === 'true' || includeDepParam === '1'

        const service = createWorkersAIService(ctx, options)
        const models = await service.discoverModels({
          ...(category ? { category } : {}),
          ...(search ? { search } : {}),
          hideExperimental,
          includeDeprecated,
        })
        return jsonResponse({
          ok: true,
          total: models.length,
          models,
        })
      }),
    },
    {
      method: 'PUT',
      path: '/api/config',
      auth: 'admin',
      handler: handle(async ({ ctx, request }) => {
        const body = await readJsonBody(request)
        const loaded = await loadConfig(ctx)
        const draft = extractConfigDraft(body)
        const issues: ConfigIssue[] = validateConfig(draft)
        if (issues.length > 0) {
          throw new RouteHttpError(400, issues[0]!.message, {
            ok: false,
            error: issues[0]!.message,
            issues,
          })
        }
        const saved = await saveConfig(ctx, {
          ...draft,
          version: Math.max(1, loaded.config.version + 1),
        })
        const status = buildStatusFromConfig(saved, Boolean(ctx.ai))
        const enabledModels = listModelsFromConfig(saved)
        return jsonResponse({
          ok: true,
          config: saved,
          status,
          modelsByCategory: groupModelsByCategory(enabledModels),
        })
      }),
    },
    {
      method: 'POST',
      path: '/api/config/reset',
      auth: 'admin',
      handler: handle(async ({ ctx }) => {
        const config = await resetConfig(ctx)
        const status = buildStatusFromConfig(config, Boolean(ctx.ai))
        const enabledModels = listModelsFromConfig(config)
        return jsonResponse({
          ok: true,
          config,
          status,
          modelsByCategory: groupModelsByCategory(enabledModels),
        })
      }),
    },
    {
      method: 'POST',
      path: '/api/test/chat',
      auth: 'admin',
      handler: handle(async ({ ctx, request }) => {
        const body = await readJsonBody(request)
        const prompt = optionalString(body['prompt']) ?? '请用一句话介绍 Cloudflare Workers AI。'
        const system = optionalString(body['system'])
        const model = optionalString(body['model'])
        const temperature = optionalNumber(body['temperature'])
        const maxTokens = optionalNumber(body['max_tokens'])

        const messages = [
          ...(system ? [{ role: 'system' as const, content: system }] : []),
          { role: 'user' as const, content: prompt },
        ]
        const service = createWorkersAIService(ctx, options)
        const result = await service.chat({
          ...(model ? { model } : {}),
          messages,
          ...(temperature !== undefined ? { temperature } : {}),
          ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
        })
        return jsonResponse({ ok: true, ...result })
      }),
    },
    {
      method: 'POST',
      path: '/api/test/image',
      auth: 'admin',
      handler: handle(async ({ ctx, request }) => {
        const body = await readJsonBody(request)
        const prompt = optionalString(body['prompt'])
        if (!prompt) throw new RouteHttpError(400, '请输入生图提示词 prompt')
        const model = optionalString(body['model'])
        const negativePrompt = optionalString(body['negative_prompt'])
        const width = optionalNumber(body['width'])
        const height = optionalNumber(body['height'])
        const steps = optionalNumber(body['steps'])
        const guidance = optionalNumber(body['guidance'])
        const seed = optionalNumber(body['seed'])

        const service = createWorkersAIService(ctx, options)
        const result = await service.generateImage({
          ...(model ? { model } : {}),
          prompt,
          ...(negativePrompt ? { negative_prompt: negativePrompt } : {}),
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
          ...(steps !== undefined ? { steps } : {}),
          ...(guidance !== undefined ? { guidance } : {}),
          ...(seed !== undefined ? { seed } : {}),
        })
        return jsonResponse({ ok: true, ...result })
      }),
    },
    {
      method: 'POST',
      path: '/api/test/tts',
      auth: 'admin',
      handler: handle(async ({ ctx, request }) => {
        const body = await readJsonBody(request)
        const text = optionalString(body['text'])
        if (!text) throw new RouteHttpError(400, '请输入要合成的文本 text')
        const model = optionalString(body['model'])
        const lang = optionalString(body['lang'])
        const speaker = optionalString(body['speaker'])
        const encoding = optionalString(body['encoding'])

        const service = createWorkersAIService(ctx, options)
        const result = await service.speak({
          ...(model ? { model } : {}),
          text,
          ...(lang ? { lang } : {}),
          ...(speaker ? { speaker } : {}),
          ...(encoding ? { encoding } : {}),
        })
        return jsonResponse({ ok: true, ...result })
      }),
    },
    {
      method: 'POST',
      path: '/api/test/embed',
      auth: 'admin',
      handler: handle(async ({ ctx, request }) => {
        const body = await readJsonBody(request)
        const model = optionalString(body['model'])
        let text: string | string[]
        if (Array.isArray(body['text'])) {
          const lines = body['text']
            .filter((item): item is string => typeof item === 'string')
            .map((s) => s.trim())
            .filter(Boolean)
          if (lines.length === 0) throw new RouteHttpError(400, '请输入至少一条待向量化文本')
          text = lines
        } else {
          const single = optionalString(body['text'])
          if (!single) throw new RouteHttpError(400, '请输入待向量化文本 text')
          text = single
        }

        const service = createWorkersAIService(ctx, options)
        const result = await service.embed({
          ...(model ? { model } : {}),
          text,
        })
        return jsonResponse({
          ok: true,
          dimensions: result.dimensions,
          count: result.vectors.length,
          sample: result.vectors[0]?.slice(0, 8) ?? [],
          alias: result.alias,
          model: result.model,
          latency_ms: result.latency_ms,
        })
      }),
    },
  ]
}

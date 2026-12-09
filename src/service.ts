import type { PluginContext } from '@qqbot/sdk'
import {
  buildChatInput,
  buildEmbedInput,
  buildImageEditInput,
  buildImageInput,
  buildSttInput,
  buildTtsInput,
  parseChatOutput,
  parseEmbedOutput,
  parseImageOutput,
  parseSttOutput,
  parseTtsOutput,
} from './adapters.js'
import {
  CONFIG_LIMITS,
  isRecord,
  isValidModelId,
  loadConfig,
  toModelInfo,
  type StoredConfig,
} from './config.js'
import {
  MODEL_CATEGORIES,
  WorkersAIError,
  type ModelCategory,
  type WorkersAIChatRequest,
  type WorkersAIChatResult,
  type WorkersAIEmbedRequest,
  type WorkersAIEmbedResult,
  type WorkersAIImageEditRequest,
  type WorkersAIImageRequest,
  type WorkersAIImageResult,
  type WorkersAIModelInfo,
  type WorkersAIPingResult,
  type WorkersAIService,
  type WorkersAISpeakRequest,
  type WorkersAISpeakResult,
  type WorkersAIStatus,
  type WorkersAITranscribeRequest,
  type WorkersAITranscribeResult,
} from './contract.js'
import { CATEGORY_META, defaultCapabilitiesFor, findPresetByModelId, inferAdapter } from './presets.js'

export interface WorkersAIServiceOptions {
  /** 测试注入自定义 fetch（默认使用全局 fetch） */
  fetchImpl?: typeof fetch
}

type ServiceContext = Pick<PluginContext, 'kv' | 'logger' | 'ai'>

function clampTimeout(requested: number | undefined, fallback: number): number {
  const base = typeof requested === 'number' && Number.isFinite(requested) ? Math.round(requested) : fallback
  return Math.max(CONFIG_LIMITS.timeoutMinMs, Math.min(CONFIG_LIMITS.timeoutMaxMs, base))
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function runWithTimeout<T>(
  work: () => Promise<T>,
  timeoutMs: number,
  meta: { model: string; alias?: string },
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const task = Promise.resolve().then(work)
  // 若超时先触发，吸收后续延迟抛错以免产生 UnhandledRejection
  void task.catch(() => {})

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new WorkersAIError('timeout', `Workers AI 调用超时（${timeoutMs} ms）：${meta.model}`, {
          model: meta.model,
          ...(meta.alias ? { alias: meta.alias } : {}),
        }),
      )
    }, timeoutMs)
  })

  try {
    return await Promise.race([task, timeoutPromise])
  } catch (err) {
    if (err instanceof WorkersAIError) throw err
    throw new WorkersAIError('upstream', `Workers AI 模型调用失败：${errorMessage(err)}`, {
      model: meta.model,
      ...(meta.alias ? { alias: meta.alias } : {}),
      detail: errorMessage(err).slice(0, 300),
      cause: err,
    })
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function assertReady(ctx: ServiceContext, config: StoredConfig): Ai {
  if (!ctx.ai) {
    throw new WorkersAIError(
      'unbound',
      '当前 Worker 未绑定 Workers AI（ctx.ai 为空），请确认 QFlareBot 已启用 AI 绑定（SDK v7+）',
    )
  }
  if (!config.enabled) {
    throw new WorkersAIError('disabled', 'Workers AI 服务当前已停用，请在管理页开启后再调用')
  }
  return ctx.ai
}

function resolveModelFromConfig(
  config: StoredConfig,
  category: ModelCategory,
  aliasOrModel?: string,
): WorkersAIModelInfo {
  const name = typeof aliasOrModel === 'string' ? aliasOrModel.trim() : ''

  if (!name) {
    const defaultAlias = config.defaults[category]
    if (defaultAlias) {
      const defEntry = config.models.find(
        (m) => m.category === category && m.alias === defaultAlias && m.enabled,
      )
      if (defEntry) return toModelInfo(defEntry, config.defaults)
    }
    const firstEnabled = config.models.find((m) => m.category === category && m.enabled)
    if (firstEnabled) return toModelInfo(firstEnabled, config.defaults)
    throw new WorkersAIError(
      'unknown_model',
      `类别「${CATEGORY_META[category].shortLabel}」没有已启用的模型，请在 Workers AI 管理页启用`,
    )
  }

  // 1) 按同类别已启用别名精确匹配
  const byAlias = config.models.find((m) => m.category === category && m.alias === name && m.enabled)
  if (byAlias) return toModelInfo(byAlias, config.defaults)

  // 2) 检查是否存在同名别名但处于禁用状态或属于其他类别，给出清晰错误
  const disabledSameCat = config.models.find((m) => m.category === category && m.alias === name && !m.enabled)
  if (disabledSameCat) {
    throw new WorkersAIError('unknown_model', `模型别名「${name}」当前未启用`, {
      alias: name,
      model: disabledSameCat.modelId,
    })
  }
  const otherCat = config.models.find((m) => m.alias === name && m.category !== category)
  if (otherCat) {
    throw new WorkersAIError(
      'unknown_model',
      `别名「${name}」属于「${CATEGORY_META[otherCat.category].shortLabel}」类别，不能用于「${CATEGORY_META[category].shortLabel}」`,
      { alias: name, model: otherCat.modelId },
    )
  }

  // 3) 按同类别已启用完整 modelId 匹配
  const byModelId = config.models.find((m) => m.category === category && m.modelId === name && m.enabled)
  if (byModelId) return toModelInfo(byModelId, config.defaults)

  // 4) 若为合法的 @cf/... 或 @hf/... 模型 ID，根据 allowArbitraryModels 放行
  if (isValidModelId(name)) {
    if (!config.allowArbitraryModels) {
      throw new WorkersAIError(
        'unknown_model',
        `模型「${name}」未在配置中启用，且管理员关闭了任意模型 ID 透传`,
        { model: name },
      )
    }
    const preset = findPresetByModelId(name)
    const adapter = inferAdapter(category, name)
    return {
      alias: name,
      modelId: name,
      category,
      adapter,
      label: preset?.label ?? name,
      ...(preset?.description ? { description: preset.description } : {}),
      capabilities: preset ? [...preset.capabilities] : defaultCapabilitiesFor(category, adapter),
      ...(preset?.defaultParams ? { defaultParams: { ...preset.defaultParams } } : {}),
      isDefault: false,
      isPreset: Boolean(preset),
    }
  }

  throw new WorkersAIError(
    'unknown_model',
    `找不到类别「${CATEGORY_META[category].shortLabel}」下的模型或别名「${name}」`,
    { alias: name },
  )
}

function computeStatus(ctx: ServiceContext, config: StoredConfig): WorkersAIStatus {
  const enabledCount = {} as Record<ModelCategory, number>
  const defaults = {} as Record<ModelCategory, string>
  let totalEnabled = 0

  for (const cat of MODEL_CATEGORIES) {
    const enabledInCat = config.models.filter((m) => m.category === cat && m.enabled)
    enabledCount[cat] = enabledInCat.length
    totalEnabled += enabledInCat.length
    const def = config.defaults[cat]
    defaults[cat] = def && enabledInCat.some((m) => m.alias === def) ? def : (enabledInCat[0]?.alias ?? '')
  }

  return {
    bound: Boolean(ctx.ai),
    enabled: config.enabled,
    allowArbitraryModels: config.allowArbitraryModels,
    defaultTimeoutMs: config.defaultTimeoutMs,
    defaults,
    enabledCount,
    totalEnabled,
  }
}

export function createWorkersAIService(
  ctx: ServiceContext,
  options: WorkersAIServiceOptions = {},
): WorkersAIService {
  const runModel = async (
    ai: Ai,
    modelId: string,
    input: Record<string, unknown>,
    timeoutMs: number,
    alias?: string,
  ): Promise<unknown> => {
    return runWithTimeout(
      () => ai.run(modelId as never, input as never) as Promise<unknown>,
      timeoutMs,
      { model: modelId, ...(alias ? { alias } : {}) },
    )
  }

  const service: WorkersAIService = {
    contractVersion: 1,

    async status(): Promise<WorkersAIStatus> {
      const { config } = await loadConfig(ctx)
      return computeStatus(ctx, config)
    },

    async listModels(category?: ModelCategory): Promise<WorkersAIModelInfo[]> {
      const { config } = await loadConfig(ctx)
      return config.models
        .filter((m) => m.enabled && (category === undefined || m.category === category))
        .map((m) => toModelInfo(m, config.defaults))
    },

    async resolve(category: ModelCategory, aliasOrModel?: string): Promise<WorkersAIModelInfo> {
      const { config } = await loadConfig(ctx)
      return resolveModelFromConfig(config, category, aliasOrModel)
    },

    async chat(req: WorkersAIChatRequest): Promise<WorkersAIChatResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'chat', req.model)
      const input = buildChatInput(req, target.defaultParams)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)

      const raw = await runModel(ai, target.modelId, input, timeoutMs, target.alias)
      const parsed = parseChatOutput(raw)
      return {
        ...parsed,
        alias: target.alias,
        model: target.modelId,
        latency_ms: Date.now() - startedAt,
      }
    },

    async generateImage(req: WorkersAIImageRequest): Promise<WorkersAIImageResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'image', req.model)
      const input = buildImageInput(target.adapter, req, target.defaultParams)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)

      const raw = await runModel(ai, target.modelId, input, timeoutMs, target.alias)
      const media = await parseImageOutput(raw)
      return {
        ...media,
        alias: target.alias,
        model: target.modelId,
        latency_ms: Date.now() - startedAt,
      }
    },

    async editImage(req: WorkersAIImageEditRequest): Promise<WorkersAIImageResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'image-edit', req.model)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)
      const input = await buildImageEditInput(target.adapter, req, target.defaultParams, {
        timeoutMs,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      })

      const raw = await runModel(ai, target.modelId, input, timeoutMs, target.alias)
      const media = await parseImageOutput(raw)
      return {
        ...media,
        alias: target.alias,
        model: target.modelId,
        latency_ms: Date.now() - startedAt,
      }
    },

    async transcribe(req: WorkersAITranscribeRequest): Promise<WorkersAITranscribeResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'stt', req.model)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)
      const input = await buildSttInput(target.adapter, req, target.defaultParams, {
        timeoutMs,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      })

      const raw = await runModel(ai, target.modelId, input, timeoutMs, target.alias)
      const parsed = parseSttOutput(raw)
      return {
        ...parsed,
        alias: target.alias,
        model: target.modelId,
        latency_ms: Date.now() - startedAt,
      }
    },

    async speak(req: WorkersAISpeakRequest): Promise<WorkersAISpeakResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'tts', req.model)
      const input = buildTtsInput(target.adapter, req, target.defaultParams)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)

      const raw = await runModel(ai, target.modelId, input, timeoutMs, target.alias)
      const media = await parseTtsOutput(raw)
      return {
        ...media,
        alias: target.alias,
        model: target.modelId,
        latency_ms: Date.now() - startedAt,
      }
    },

    async embed(req: WorkersAIEmbedRequest): Promise<WorkersAIEmbedResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'embedding', req.model)
      const input = buildEmbedInput(req, target.defaultParams)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)

      const raw = await runModel(ai, target.modelId, input, timeoutMs, target.alias)
      const parsed = parseEmbedOutput(raw)
      return {
        ...parsed,
        alias: target.alias,
        model: target.modelId,
        latency_ms: Date.now() - startedAt,
      }
    },

    async raw(
      model: string,
      input: Record<string, unknown>,
      opts?: { timeout_ms?: number },
    ): Promise<unknown> {
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const modelId = typeof model === 'string' ? model.trim() : ''
      if (!isValidModelId(modelId)) {
        throw new WorkersAIError(
          'bad_request',
          `raw() 仅接受合法的 @cf/... 或 @hf/... 模型 ID，收到：${String(model)}`,
        )
      }
      if (!isRecord(input)) {
        throw new WorkersAIError('bad_request', 'raw() 的 input 必须是普通 JSON 对象')
      }
      const timeoutMs = clampTimeout(opts?.timeout_ms, config.defaultTimeoutMs)
      return runModel(ai, modelId, input, timeoutMs)
    },

    async ping(opts?: { category?: ModelCategory; model?: string }): Promise<WorkersAIPingResult> {
      const startedAt = Date.now()
      const category: ModelCategory = opts?.category ?? 'chat'
      let resolvedAlias: string | undefined
      let resolvedModel: string | undefined
      try {
        const { config } = await loadConfig(ctx)
        assertReady(ctx, config)
        const target = resolveModelFromConfig(config, category, opts?.model)
        resolvedAlias = target.alias
        resolvedModel = target.modelId

        switch (category) {
          case 'chat': {
            const res = await service.chat({
              model: target.alias,
              messages: [{ role: 'user', content: 'Reply with OK.' }],
              max_tokens: 16,
              temperature: 0,
            })
            return {
              ok: true,
              category,
              alias: res.alias,
              model: res.model,
              latency_ms: res.latency_ms,
              detail: res.text.trim().slice(0, 80) || 'OK',
            }
          }
          case 'embedding': {
            const res = await service.embed({ model: target.alias, text: 'ping' })
            return {
              ok: true,
              category,
              alias: res.alias,
              model: res.model,
              latency_ms: res.latency_ms,
              detail: `${res.dimensions} 维向量`,
            }
          }
          case 'image': {
            const res = await service.generateImage({
              model: target.alias,
              prompt: 'minimal dot on white background',
              steps: 1,
            })
            return {
              ok: true,
              category,
              alias: res.alias,
              model: res.model,
              latency_ms: res.latency_ms,
              detail: `${res.contentType} · ${(res.byteSize / 1024).toFixed(1)} KB`,
            }
          }
          case 'tts': {
            const res = await service.speak({ model: target.alias, text: 'OK' })
            return {
              ok: true,
              category,
              alias: res.alias,
              model: res.model,
              latency_ms: res.latency_ms,
              detail: `${res.contentType} · ${(res.byteSize / 1024).toFixed(1)} KB`,
            }
          }
          case 'image-edit':
          case 'stt': {
            return {
              ok: true,
              category,
              alias: target.alias,
              model: target.modelId,
              latency_ms: Date.now() - startedAt,
              detail: '绑定与模型解析正常（需提供媒体输入执行推理）',
            }
          }
        }
      } catch (err) {
        const latencyMs = Date.now() - startedAt
        if (err instanceof WorkersAIError) {
          return {
            ok: false,
            category,
            ...(err.alias ?? resolvedAlias ? { alias: err.alias ?? resolvedAlias } : {}),
            ...(err.model ?? resolvedModel ? { model: err.model ?? resolvedModel } : {}),
            latency_ms: latencyMs,
            error: err.message,
            code: err.code,
          }
        }
        return {
          ok: false,
          category,
          ...(resolvedAlias ? { alias: resolvedAlias } : {}),
          ...(resolvedModel ? { model: resolvedModel } : {}),
          latency_ms: latencyMs,
          error: errorMessage(err),
        }
      }
    },
  }

  return service
}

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
  resolveTtsFallbackMime,
  shouldReturnRawResponse,
} from './adapters.js'
import {
  ALIAS_PATTERN,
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
  type ModelAdapter,
  type ModelCapability,
  type ModelCategory,
  type WorkersAICatalogItem,
  type WorkersAIChatRequest,
  type WorkersAIChatResult,
  type WorkersAIDiscoverModelsOptions,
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
import {
  CATEGORY_META,
  defaultCapabilitiesFor,
  findPresetByModelId,
  inferAdapter,
  isWebSocketOnlyModel,
} from './presets.js'

export interface WorkersAIServiceOptions {
  /** 测试注入自定义 fetch（默认使用全局 fetch） */
  fetchImpl?: typeof fetch
}

type ServiceContext = Pick<PluginContext, 'kv' | 'logger' | 'ai'>

const CATALOG_PAGE_SIZE = 100
const CATALOG_MAX_PAGES = 3

function clampTimeout(requested: number | undefined, fallback: number): number {
  const base = typeof requested === 'number' && Number.isFinite(requested) ? Math.round(requested) : fallback
  return Math.max(CONFIG_LIMITS.timeoutMinMs, Math.min(CONFIG_LIMITS.timeoutMaxMs, base))
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

interface CallBudget {
  readonly timeoutMs: number
  readonly deadline: number
  readonly signal: AbortSignal
  isTimedOut(): boolean
  remainingMs(): number
  cleanup(): void
}

function createCallBudget(timeoutMs: number): CallBudget {
  const controller = new AbortController()
  const deadline = Date.now() + timeoutMs
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error(`Workers AI 调用超时（${timeoutMs} ms）`))
  }, timeoutMs)

  return {
    timeoutMs,
    deadline,
    signal: controller.signal,
    isTimedOut: () => timedOut || controller.signal.aborted,
    remainingMs: () => Math.max(0, deadline - Date.now()),
    cleanup: () => clearTimeout(timer),
  }
}

async function executeWithinBudget<T>(
  budget: CallBudget,
  work: () => Promise<T>,
  meta: { model: string; alias?: string },
): Promise<T> {
  if (budget.isTimedOut() || budget.remainingMs() <= 0) {
    throw new WorkersAIError('timeout', `Workers AI 调用超时（${budget.timeoutMs} ms）：${meta.model}`, {
      model: meta.model,
      ...(meta.alias ? { alias: meta.alias } : {}),
    })
  }

  let onAbort: (() => void) | undefined
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(
        new WorkersAIError('timeout', `Workers AI 调用超时（${budget.timeoutMs} ms）：${meta.model}`, {
          model: meta.model,
          ...(meta.alias ? { alias: meta.alias } : {}),
        }),
      )
    }
    if (budget.signal.aborted) {
      onAbort()
    } else {
      budget.signal.addEventListener('abort', onAbort, { once: true })
    }
  })

  const task = Promise.resolve().then(work)
  // 若超时先触发，吸收后续延迟抛错以免产生 UnhandledRejection
  void task.catch(() => {})

  try {
    return await Promise.race([task, abortPromise])
  } catch (err) {
    if (err instanceof WorkersAIError) {
      if (err.code === 'timeout' && !err.model) {
        throw new WorkersAIError('timeout', `Workers AI 调用超时（${budget.timeoutMs} ms）：${meta.model}`, {
          model: meta.model,
          ...(meta.alias ? { alias: meta.alias } : {}),
          cause: err,
        })
      }
      throw err
    }
    if (budget.isTimedOut()) {
      throw new WorkersAIError('timeout', `Workers AI 调用超时（${budget.timeoutMs} ms）：${meta.model}`, {
        model: meta.model,
        ...(meta.alias ? { alias: meta.alias } : {}),
        cause: err,
      })
    }
    throw new WorkersAIError('upstream', `Workers AI 模型调用失败：${errorMessage(err)}`, {
      model: meta.model,
      ...(meta.alias ? { alias: meta.alias } : {}),
      detail: errorMessage(err).slice(0, 300),
      cause: err,
    })
  } finally {
    if (onAbort) budget.signal.removeEventListener('abort', onAbort)
  }
}

function assertBound(ctx: ServiceContext): Ai {
  if (!ctx.ai) {
    throw new WorkersAIError(
      'unbound',
      '当前 Worker 未绑定 Workers AI（ctx.ai 为空），请确认 QFlareBot 已启用 AI 绑定（SDK v7+）',
    )
  }
  return ctx.ai
}

function assertReady(ctx: ServiceContext, config: StoredConfig): Ai {
  const ai = assertBound(ctx)
  if (!config.enabled) {
    throw new WorkersAIError('disabled', 'Workers AI 服务当前已停用，请在管理页开启后再调用')
  }
  return ai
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
    const preset = findPresetByModelId(name, category)
    const adapter = inferAdapter(category, name)
    return {
      alias: name,
      modelId: name,
      category,
      adapter,
      label: preset?.label ?? name,
      ...(preset?.description ? { description: preset.description } : {}),
      capabilities: preset ? [...preset.capabilities] : defaultCapabilitiesFor(category, adapter),
      ...(preset?.defaultParams ? { defaultParams: structuredClone(preset.defaultParams) } : {}),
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

export function buildStatusFromConfig(config: StoredConfig, bound: boolean): WorkersAIStatus {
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
    bound,
    enabled: config.enabled,
    allowArbitraryModels: config.allowArbitraryModels,
    defaultTimeoutMs: config.defaultTimeoutMs,
    defaults,
    enabledCount,
    totalEnabled,
  }
}

export function listModelsFromConfig(
  config: StoredConfig,
  category?: ModelCategory,
): WorkersAIModelInfo[] {
  return config.models
    .filter((m) => m.enabled && (category === undefined || m.category === category))
    .map((m) => toModelInfo(m, config.defaults))
}

// ---------- 实时官方模型目录映射（ctx.ai.models()） ----------

function mapTaskNameToCategory(taskName: string): ModelCategory | undefined {
  switch (taskName.trim().toLowerCase()) {
    case 'text generation':
      return 'chat'
    case 'text-to-image':
      return 'image'
    case 'image-to-image':
      return 'image-edit'
    case 'automatic speech recognition':
      return 'stt'
    case 'text-to-speech':
      return 'tts'
    case 'text embeddings':
      return 'embedding'
    default:
      return undefined
  }
}

function deriveSuggestedAlias(modelId: string, category?: ModelCategory, suffix?: string): string {
  const preset = findPresetByModelId(modelId, category)
  if (preset && (!category || preset.category === category)) {
    return preset.alias
  }
  const lastSeg = modelId.split('/').pop() || modelId
  let base = lastSeg
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/, '')
  if (!base) base = 'model'
  if (suffix && !base.endsWith(suffix)) {
    const maxBaseLen = Math.max(1, 40 - suffix.length)
    base = `${base.slice(0, maxBaseLen)}${suffix}`
  }
  const candidate = base.slice(0, 40)
  return ALIAS_PATTERN.test(candidate) ? candidate : 'custom-model'
}

function extractCatalogPage(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (isRecord(raw)) {
    if (Array.isArray(raw['result'])) return raw['result']
    if (Array.isArray(raw['models'])) return raw['models']
  }
  throw new WorkersAIError('bad_response', 'Workers AI models() 返回了无法解析的目录结构')
}

function mapCatalogEntry(
  raw: unknown,
  config: StoredConfig,
  filterCategory?: ModelCategory,
): WorkersAICatalogItem | undefined {
  if (!isRecord(raw)) return undefined
  const modelId = typeof raw['name'] === 'string' ? raw['name'].trim() : ''
  if (!modelId) return undefined

  const id = typeof raw['id'] === 'string' && raw['id'].trim() ? raw['id'].trim() : modelId
  const description = typeof raw['description'] === 'string' ? raw['description'].trim() : ''
  const taskObj = isRecord(raw['task']) ? raw['task'] : undefined
  const task = taskObj && typeof taskObj['name'] === 'string' ? taskObj['name'].trim() : ''
  const wsOnly = isWebSocketOnlyModel(modelId)
  const primaryCategory = !wsOnly && isValidModelId(modelId) ? mapTaskNameToCategory(task) : undefined

  const lowerId = modelId.toLowerCase()
  const extraCategories: ModelCategory[] = []
  if (primaryCategory === 'image' && lowerId.includes('flux-2')) {
    extraCategories.push('image-edit')
  }

  const tags: string[] = Array.isArray(raw['tags'])
    ? raw['tags'].filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim())
    : []
  const tagsLower = tags.map((t) => t.toLowerCase())
  if (wsOnly && !tagsLower.includes('websocket-only')) {
    tags.push('websocket-only')
    tagsLower.push('websocket-only')
  }

  const properties: Record<string, string> = {}
  const propsLower: Record<string, string> = {}
  if (Array.isArray(raw['properties'])) {
    for (const prop of raw['properties']) {
      if (!isRecord(prop) || typeof prop['property_id'] !== 'string') continue
      const key = prop['property_id'].trim()
      if (!key) continue
      const rawVal = prop['value']
      let val = ''
      if (rawVal === undefined || rawVal === null) {
        val = ''
      } else if (typeof rawVal === 'string') {
        val = rawVal.trim()
      } else if (typeof rawVal === 'number' || typeof rawVal === 'boolean') {
        val = String(rawVal)
      } else {
        try {
          val = JSON.stringify(rawVal)
        } catch {
          val = String(rawVal)
        }
      }
      properties[key] = val
      propsLower[key.toLowerCase()] = val.toLowerCase()
    }
  }
  if (wsOnly) {
    properties['websocket_only'] = 'true'
    propsLower['websocket_only'] = 'true'
  }

  const beta =
    propsLower['beta'] === 'true' ||
    propsLower['experimental'] === 'true' ||
    tagsLower.includes('beta') ||
    tagsLower.includes('experimental')

  const deprecationDate =
    properties['planned_deprecation_date'] ||
    properties['deprecation_date'] ||
    undefined
  let pastDeprecation = false
  if (deprecationDate) {
    const parsedTs = Date.parse(deprecationDate)
    if (Number.isFinite(parsedTs) && parsedTs <= Date.now()) {
      pastDeprecation = true
    }
  }
  const deprecated =
    propsLower['deprecated'] === 'true' ||
    tagsLower.includes('deprecated') ||
    pastDeprecation

  let effectiveCategory = primaryCategory
  if (filterCategory) {
    if (primaryCategory === filterCategory) {
      effectiveCategory = primaryCategory
    } else if (extraCategories.includes(filterCategory)) {
      effectiveCategory = filterCategory
    } else {
      return undefined
    }
  }

  const recommendedAdapter: ModelAdapter | undefined = effectiveCategory
    ? inferAdapter(effectiveCategory, modelId)
    : undefined

  const capSet = new Set<ModelCapability>(
    effectiveCategory && recommendedAdapter
      ? defaultCapabilitiesFor(effectiveCategory, recommendedAdapter)
      : [],
  )
  if (effectiveCategory === 'chat') {
    if (
      propsLower['function_calling'] === 'true' ||
      tagsLower.some((t) => t.includes('function') || t === 'tools')
    ) {
      capSet.add('tools')
    }
    if (
      propsLower['vision'] === 'true' ||
      propsLower['multimodal'] === 'true' ||
      tagsLower.some((t) => t.includes('vision') || t.includes('multimodal')) ||
      /vision|gemma-4|llama-4-scout/i.test(modelId)
    ) {
      capSet.add('vision')
    }
    if (
      tagsLower.some((t) => t.includes('reason')) ||
      /qwq|qwen3|deepseek-r1|gpt-oss|gemma-4/i.test(modelId)
    ) {
      capSet.add('reasoning')
    }
    if (
      propsLower['json_mode'] === 'true' ||
      propsLower['structured_outputs'] === 'true' ||
      tagsLower.includes('json')
    ) {
      capSet.add('json')
    }
  }
  if (extraCategories.includes('image-edit')) {
    capSet.add('image-edit')
  }

  const suffix =
    effectiveCategory === 'image-edit' && primaryCategory === 'image' ? '-edit' : undefined
  const suggestedAlias = deriveSuggestedAlias(modelId, effectiveCategory, suffix)
  const configured = config.models.some(
    (m) => m.modelId === modelId && (!effectiveCategory || m.category === effectiveCategory),
  )

  return {
    id,
    modelId,
    name: modelId.split('/').pop() || modelId,
    description,
    task,
    ...(effectiveCategory ? { category: effectiveCategory } : {}),
    ...(extraCategories.length > 0 && effectiveCategory === primaryCategory ? { extraCategories } : {}),
    ...(recommendedAdapter ? { recommendedAdapter } : {}),
    suggestedAlias,
    capabilities: Array.from(capSet),
    tags,
    properties,
    beta,
    deprecated,
    ...(deprecationDate ? { deprecationDate } : {}),
    configured,
  }
}

export function createWorkersAIService(
  ctx: ServiceContext,
  options: WorkersAIServiceOptions = {},
): WorkersAIService {
  const runModelWithBudget = async (
    ai: Ai,
    modelId: string,
    input: Record<string, unknown>,
    budget: CallBudget,
    alias?: string,
  ): Promise<unknown> => {
    return executeWithinBudget(
      budget,
      () => ai.run(modelId as never, input as never, { signal: budget.signal }) as Promise<unknown>,
      { model: modelId, ...(alias ? { alias } : {}) },
    )
  }

  const service: WorkersAIService = {
    contractVersion: 1,

    async status(): Promise<WorkersAIStatus> {
      const { config } = await loadConfig(ctx)
      return buildStatusFromConfig(config, Boolean(ctx.ai))
    },

    async listModels(category?: ModelCategory): Promise<WorkersAIModelInfo[]> {
      const { config } = await loadConfig(ctx)
      return listModelsFromConfig(config, category)
    },

    async discoverModels(opts?: WorkersAIDiscoverModelsOptions): Promise<WorkersAICatalogItem[]> {
      const ai = assertBound(ctx)
      const modelsFn = (ai as unknown as { models?: unknown }).models
      if (typeof modelsFn !== 'function') {
        throw new WorkersAIError(
          'unsupported',
          '当前 Workers AI 运行时不支持 ai.models() 目录拉取接口',
        )
      }

      const { config } = await loadConfig(ctx)
      const search = typeof opts?.search === 'string' && opts.search.trim() ? opts.search.trim() : undefined
      const searchTokens = search ? search.toLowerCase().split(/\s+/).filter(Boolean) : []
      const hideExperimental = opts?.hideExperimental ?? false
      const includeDeprecated = opts?.includeDeprecated ?? false

      const budget = createCallBudget(config.defaultTimeoutMs)
      try {
        const seen = new Set<string>()
        const items: WorkersAICatalogItem[] = []

        for (let page = 1; page <= CATALOG_MAX_PAGES; page += 1) {
          const params: AiModelsSearchParams = {
            per_page: CATALOG_PAGE_SIZE,
            page,
            hide_experimental: hideExperimental,
            ...(search && searchTokens.length === 1 ? { search } : {}),
          }
          const rawPage = await executeWithinBudget(
            budget,
            () => (modelsFn as (p?: AiModelsSearchParams) => Promise<unknown>).call(ai, params),
            { model: 'ai.models()' },
          )
          const pageRows = extractCatalogPage(rawPage)
          for (const row of pageRows) {
            const mapped = mapCatalogEntry(row, config, opts?.category)
            if (!mapped) continue
            if (!includeDeprecated && mapped.deprecated) continue
            if (searchTokens.length > 0) {
              const haystack = [
                mapped.modelId,
                mapped.name,
                mapped.description,
                mapped.task,
                ...mapped.tags,
              ]
                .join(' ')
                .toLowerCase()
              if (!searchTokens.every((tok) => haystack.includes(tok))) continue
            }
            const dedupeKey = `${mapped.category ?? ''}:${mapped.modelId}`
            if (seen.has(dedupeKey)) continue
            seen.add(dedupeKey)
            items.push(mapped)
          }
          if (pageRows.length < CATALOG_PAGE_SIZE) break
        }

        return items
      } finally {
        budget.cleanup()
      }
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
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)
      const budget = createCallBudget(timeoutMs)

      try {
        const input = await buildChatInput(req, target.defaultParams, {
          timeoutMs,
          deadline: budget.deadline,
          signal: budget.signal,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        })
        const raw = await runModelWithBudget(ai, target.modelId, input, budget, target.alias)
        const parsed = parseChatOutput(raw)
        return {
          ...parsed,
          alias: target.alias,
          model: target.modelId,
          latency_ms: Date.now() - startedAt,
        }
      } finally {
        budget.cleanup()
      }
    },

    async generateImage(req: WorkersAIImageRequest): Promise<WorkersAIImageResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'image', req.model)
      const input = buildImageInput(target.adapter, req, target.defaultParams, target.modelId)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)
      const budget = createCallBudget(timeoutMs)

      try {
        const runOpts: AiOptions = shouldReturnRawResponse(target.adapter, target.modelId)
          ? { signal: budget.signal, returnRawResponse: true }
          : { signal: budget.signal }
        const media = await executeWithinBudget(
          budget,
          async () => {
            const raw = await (ai.run(target.modelId as never, input as never, runOpts) as Promise<unknown>)
            return parseImageOutput(raw, { signal: budget.signal })
          },
          { model: target.modelId, alias: target.alias },
        )
        return {
          ...media,
          alias: target.alias,
          model: target.modelId,
          latency_ms: Date.now() - startedAt,
        }
      } finally {
        budget.cleanup()
      }
    },

    async editImage(req: WorkersAIImageEditRequest): Promise<WorkersAIImageResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'image-edit', req.model)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)
      const budget = createCallBudget(timeoutMs)

      try {
        const input = await buildImageEditInput(
          target.adapter,
          req,
          target.defaultParams,
          {
            timeoutMs,
            deadline: budget.deadline,
            signal: budget.signal,
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          },
          target.modelId,
        )

        const media = await executeWithinBudget(
          budget,
          async () => {
            const raw = await (ai.run(target.modelId as never, input as never, {
              signal: budget.signal,
            }) as Promise<unknown>)
            return parseImageOutput(raw, { signal: budget.signal })
          },
          { model: target.modelId, alias: target.alias },
        )
        return {
          ...media,
          alias: target.alias,
          model: target.modelId,
          latency_ms: Date.now() - startedAt,
        }
      } finally {
        budget.cleanup()
      }
    },

    async transcribe(req: WorkersAITranscribeRequest): Promise<WorkersAITranscribeResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'stt', req.model)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)
      const budget = createCallBudget(timeoutMs)

      try {
        const input = await buildSttInput(
          target.adapter,
          req,
          target.defaultParams,
          {
            timeoutMs,
            deadline: budget.deadline,
            signal: budget.signal,
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          },
          target.modelId,
        )

        const raw = await runModelWithBudget(ai, target.modelId, input, budget, target.alias)
        const parsed = parseSttOutput(raw)
        return {
          ...parsed,
          alias: target.alias,
          model: target.modelId,
          latency_ms: Date.now() - startedAt,
        }
      } finally {
        budget.cleanup()
      }
    },

    async speak(req: WorkersAISpeakRequest): Promise<WorkersAISpeakResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'tts', req.model)
      const input = buildTtsInput(target.adapter, req, target.defaultParams)
      const fallbackMime = resolveTtsFallbackMime(target.adapter, input)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)
      const budget = createCallBudget(timeoutMs)

      try {
        const runOpts: AiOptions = shouldReturnRawResponse(target.adapter, target.modelId)
          ? { signal: budget.signal, returnRawResponse: true }
          : { signal: budget.signal }
        const media = await executeWithinBudget(
          budget,
          async () => {
            const raw = await (ai.run(target.modelId as never, input as never, runOpts) as Promise<unknown>)
            return parseTtsOutput(raw, fallbackMime, { signal: budget.signal })
          },
          { model: target.modelId, alias: target.alias },
        )
        return {
          ...media,
          alias: target.alias,
          model: target.modelId,
          latency_ms: Date.now() - startedAt,
        }
      } finally {
        budget.cleanup()
      }
    },

    async embed(req: WorkersAIEmbedRequest): Promise<WorkersAIEmbedResult> {
      const startedAt = Date.now()
      const { config } = await loadConfig(ctx)
      const ai = assertReady(ctx, config)
      const target = resolveModelFromConfig(config, 'embedding', req.model)
      const input = buildEmbedInput(req, target.defaultParams)
      const timeoutMs = clampTimeout(req.timeout_ms, config.defaultTimeoutMs)
      const budget = createCallBudget(timeoutMs)

      try {
        const raw = await runModelWithBudget(ai, target.modelId, input, budget, target.alias)
        const parsed = parseEmbedOutput(raw)
        return {
          ...parsed,
          alias: target.alias,
          model: target.modelId,
          latency_ms: Date.now() - startedAt,
        }
      } finally {
        budget.cleanup()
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
      if (!config.allowArbitraryModels) {
        const isEnabledModel = config.models.some((m) => m.enabled && m.modelId === modelId)
        if (!isEnabledModel) {
          throw new WorkersAIError(
            'disabled',
            '已关闭透传未登记模型，请在管理页启用该模型或开启透传开关',
            { model: modelId },
          )
        }
      }
      const timeoutMs = clampTimeout(opts?.timeout_ms, config.defaultTimeoutMs)
      const budget = createCallBudget(timeoutMs)
      try {
        return await runModelWithBudget(ai, modelId, input, budget)
      } finally {
        budget.cleanup()
      }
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
            const isThinkingModel =
              target.capabilities.includes('reasoning') ||
              /gemma-4|qwen3|qwq|deepseek-r1|gpt-oss|kimi-k2|glm-4\.7|nemotron-3/i.test(target.modelId)
            const supportsChatTemplateKwargs = /gemma-4|kimi-k2|glm-4\.7|nemotron-3/i.test(target.modelId)
            const res = await service.chat({
              model: target.alias,
              messages: [{ role: 'user', content: 'Reply with OK.' }],
              max_tokens: isThinkingModel ? 64 : 16,
              temperature: 0,
              ...(supportsChatTemplateKwargs
                ? { extra_body: { chat_template_kwargs: { enable_thinking: false } } }
                : {}),
            })
            return {
              ok: true,
              category,
              alias: res.alias,
              model: res.model,
              latency_ms: res.latency_ms,
              detail: res.text.trim().slice(0, 80) || res.reasoning?.trim().slice(0, 80) || 'OK',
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

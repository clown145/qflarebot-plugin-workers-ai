import type { PluginContext } from '@qqbot/sdk'
import {
  MODEL_CATEGORIES,
  type ModelAdapter,
  type ModelCapability,
  type ModelCategory,
  type WorkersAIModelInfo,
} from './contract.js'
import { CATEGORY_META, MODEL_PRESETS, defaultCapabilitiesFor, findPresetByModelId } from './presets.js'

export const CONFIG_KEY = 'config:v1'

export const CONFIG_LIMITS = {
  timeoutMinMs: 1_000,
  timeoutMaxMs: 60_000,
  defaultTimeoutMs: 25_000,
  maxModels: 64,
  maxBodyBytes: 256 * 1024,
} as const

export const ALIAS_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,39}$/
export const MODEL_ID_PATTERN = /^@(?:cf|hf)\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)+$/

export interface StoredModelEntry {
  alias: string
  modelId: string
  category: ModelCategory
  adapter: ModelAdapter
  label: string
  description?: string
  capabilities: ModelCapability[]
  defaultParams?: Record<string, unknown>
  enabled: boolean
  isPreset: boolean
}

export interface StoredConfig {
  version: number
  enabled: boolean
  defaultTimeoutMs: number
  allowArbitraryModels: boolean
  defaults: Record<ModelCategory, string>
  models: StoredModelEntry[]
}

export interface ConfigIssue {
  path: string
  message: string
}

export interface LoadedConfig {
  config: StoredConfig
  stored: boolean
  corrupt: boolean
}

const VALID_CATEGORIES = new Set<string>(MODEL_CATEGORIES)
const VALID_ADAPTERS = new Set<string>([
  'chat',
  'image-flux',
  'image-flux2',
  'image-sdxl',
  'edit-flux2',
  'edit-img2img',
  'edit-inpainting',
  'edit-b64',
  'stt-whisper-b64',
  'stt-whisper-bytes',
  'stt-deepgram',
  'tts-melotts',
  'tts-aura',
  'embedding',
])
const VALID_CAPABILITIES = new Set<string>([
  'text',
  'vision',
  'tools',
  'json',
  'reasoning',
  'image',
  'image-edit',
  'inpainting',
  'stt',
  'tts',
  'embedding',
])

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isValidModelId(modelId: string): boolean {
  return MODEL_ID_PATTERN.test(modelId) && modelId.length <= 160
}

export function isModelCategory(value: unknown): value is ModelCategory {
  return typeof value === 'string' && VALID_CATEGORIES.has(value)
}

export function isModelAdapter(value: unknown): value is ModelAdapter {
  return typeof value === 'string' && VALID_ADAPTERS.has(value)
}

export function createDefaultConfig(): StoredConfig {
  const defaults = {} as Record<ModelCategory, string>
  for (const cat of MODEL_CATEGORIES) defaults[cat] = ''

  const models: StoredModelEntry[] = MODEL_PRESETS.map((preset) => {
    if (preset.isCategoryDefault && preset.defaultEnabled) {
      defaults[preset.category] = preset.alias
    }
    return {
      alias: preset.alias,
      modelId: preset.modelId,
      category: preset.category,
      adapter: preset.adapter,
      label: preset.label,
      description: preset.description,
      capabilities: [...preset.capabilities],
      ...(preset.defaultParams ? { defaultParams: structuredClone(preset.defaultParams) } : {}),
      enabled: preset.defaultEnabled,
      isPreset: true,
    }
  })

  return {
    version: 1,
    enabled: true,
    defaultTimeoutMs: CONFIG_LIMITS.defaultTimeoutMs,
    allowArbitraryModels: true,
    defaults,
    models,
  }
}

const BLOCKED_PARAM_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_PARAM_DEPTH = 4

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function sanitizeParamValue(value: unknown, depth: number): unknown {
  if (value === null) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined
  }
  if (depth >= MAX_PARAM_DEPTH) return undefined

  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const item of value) {
      const cleaned = sanitizeParamValue(item, depth + 1)
      if (cleaned !== undefined) out.push(cleaned)
    }
    return out
  }

  if (isPlainObject(value)) {
    const rawEntries = Object.entries(value)
    const out: Record<string, unknown> = {}
    for (const [rawKey, v] of rawEntries) {
      const key = rawKey.trim()
      if (!key || BLOCKED_PARAM_KEYS.has(key) || v === undefined) continue
      const cleaned = sanitizeParamValue(v, depth + 1)
      if (cleaned !== undefined) {
        out[key] = cleaned
      }
    }
    if (Object.keys(out).length === 0 && rawEntries.length > 0) {
      return undefined
    }
    return out
  }

  return undefined
}

export function sanitizeParams(raw: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) return undefined
  const out: Record<string, unknown> = {}
  for (const [rawKey, v] of Object.entries(raw)) {
    const key = rawKey.trim()
    if (!key || BLOCKED_PARAM_KEYS.has(key) || v === undefined) continue
    const cleaned = sanitizeParamValue(v, 1)
    if (cleaned !== undefined) {
      out[key] = cleaned
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function normalizeConfig(raw: unknown): StoredConfig {
  const fallback = createDefaultConfig()
  if (!isRecord(raw)) return fallback

  const version =
    typeof raw['version'] === 'number' && Number.isInteger(raw['version']) && raw['version'] >= 1
      ? raw['version']
      : 1
  const enabled = typeof raw['enabled'] === 'boolean' ? raw['enabled'] : true
  const rawTimeout = raw['defaultTimeoutMs']
  const defaultTimeoutMs =
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout)
      ? Math.round(rawTimeout)
      : CONFIG_LIMITS.defaultTimeoutMs
  const allowArbitraryModels =
    typeof raw['allowArbitraryModels'] === 'boolean' ? raw['allowArbitraryModels'] : true

  const rawModels = Array.isArray(raw['models']) ? raw['models'] : fallback.models
  const models: StoredModelEntry[] = []
  for (const item of rawModels) {
    if (!isRecord(item)) continue
    const category: ModelCategory = isModelCategory(item['category']) ? item['category'] : 'chat'
    const rawAdapter = item['adapter']
    const adapter: ModelAdapter = isModelAdapter(rawAdapter)
      ? rawAdapter
      : CATEGORY_META[category].defaultAdapter
    const alias = typeof item['alias'] === 'string' ? item['alias'].trim() : ''
    const modelId = typeof item['modelId'] === 'string' ? item['modelId'].trim() : ''
    const preset = findPresetByModelId(modelId, category)
    const label =
      typeof item['label'] === 'string' && item['label'].trim()
        ? item['label'].trim()
        : preset?.label ?? (alias || modelId)
    const description =
      typeof item['description'] === 'string' && item['description'].trim()
        ? item['description'].trim()
        : undefined
    const rawCaps = Array.isArray(item['capabilities'])
      ? item['capabilities'].filter((c): c is ModelCapability => typeof c === 'string' && VALID_CAPABILITIES.has(c))
      : undefined
    const capabilities =
      rawCaps && rawCaps.length > 0
        ? Array.from(new Set(rawCaps))
        : preset
          ? [...preset.capabilities]
          : defaultCapabilitiesFor(category, adapter)
    const defaultParams = sanitizeParams(item['defaultParams'])
    const itemEnabled = typeof item['enabled'] === 'boolean' ? item['enabled'] : true
    const isPreset = typeof item['isPreset'] === 'boolean' ? item['isPreset'] : Boolean(preset)

    models.push({
      alias,
      modelId,
      category,
      adapter,
      label,
      ...(description ? { description } : {}),
      capabilities,
      ...(defaultParams ? { defaultParams } : {}),
      enabled: itemEnabled,
      isPreset,
    })
  }

  const rawDefaults = isRecord(raw['defaults']) ? raw['defaults'] : {}
  const defaults = {} as Record<ModelCategory, string>
  for (const cat of MODEL_CATEGORIES) {
    const val = rawDefaults[cat]
    defaults[cat] = typeof val === 'string' ? val.trim() : ''
  }

  return {
    version,
    enabled,
    defaultTimeoutMs,
    allowArbitraryModels,
    defaults,
    models,
  }
}

export function validateConfig(config: StoredConfig): ConfigIssue[] {
  const issues: ConfigIssue[] = []

  if (
    !Number.isInteger(config.defaultTimeoutMs) ||
    config.defaultTimeoutMs < CONFIG_LIMITS.timeoutMinMs ||
    config.defaultTimeoutMs > CONFIG_LIMITS.timeoutMaxMs
  ) {
    issues.push({
      path: 'defaultTimeoutMs',
      message: `默认超时须为 ${CONFIG_LIMITS.timeoutMinMs}–${CONFIG_LIMITS.timeoutMaxMs} 毫秒之间的整数`,
    })
  }

  if (config.models.length > CONFIG_LIMITS.maxModels) {
    issues.push({
      path: 'models',
      message: `模型条目不能超过 ${CONFIG_LIMITS.maxModels} 个`,
    })
  }

  const seenByCategory = new Map<ModelCategory, Set<string>>()
  const seenGlobal = new Set<string>()
  for (const cat of MODEL_CATEGORIES) seenByCategory.set(cat, new Set())

  config.models.forEach((m, index) => {
    const prefix = `models[${index}]`
    if (!ALIAS_PATTERN.test(m.alias)) {
      issues.push({
        path: `${prefix}.alias`,
        message: `第 ${index + 1} 个模型的别名「${m.alias}」不合法（需以字母或数字开头，长度 1–40，仅含字母/数字/._:-）`,
      })
    } else if (seenGlobal.has(m.alias)) {
      issues.push({
        path: `${prefix}.alias`,
        message: `模型别名「${m.alias}」重复，请保持全局唯一`,
      })
    } else {
      seenGlobal.add(m.alias)
      seenByCategory.get(m.category)?.add(m.alias)
    }

    if (!isValidModelId(m.modelId)) {
      issues.push({
        path: `${prefix}.modelId`,
        message: `模型「${m.alias || `#${index + 1}`}」的 ID「${m.modelId}」不合法，需以 @cf/ 或 @hf/ 开头（如 @cf/meta/llama-3.3-70b-instruct-fp8-fast）`,
      })
    }

    const allowedAdapters = CATEGORY_META[m.category].adapters
    if (!allowedAdapters.includes(m.adapter)) {
      issues.push({
        path: `${prefix}.adapter`,
        message: `模型「${m.alias || `#${index + 1}`}」的适配器「${m.adapter}」与类别「${m.category}」不匹配`,
      })
    }

    if (!m.label.trim() || m.label.length > 80) {
      issues.push({
        path: `${prefix}.label`,
        message: `模型「${m.alias || `#${index + 1}`}」的显示名称长度须在 1–80 字符之间`,
      })
    }
  })

  for (const cat of MODEL_CATEGORIES) {
    const defAlias = config.defaults[cat]
    if (!defAlias) continue
    const target = config.models.find((m) => m.category === cat && m.alias === defAlias)
    if (!target) {
      issues.push({
        path: `defaults.${cat}`,
        message: `类别「${CATEGORY_META[cat].shortLabel}」的默认别名「${defAlias}」不存在`,
      })
    } else if (!target.enabled) {
      issues.push({
        path: `defaults.${cat}`,
        message: `类别「${CATEGORY_META[cat].shortLabel}」的默认别名「${defAlias}」未启用`,
      })
    }
  }

  return issues
}

export function toModelInfo(entry: StoredModelEntry, defaults: Record<ModelCategory, string>): WorkersAIModelInfo {
  return {
    alias: entry.alias,
    modelId: entry.modelId,
    category: entry.category,
    adapter: entry.adapter,
    label: entry.label,
    ...(entry.description ? { description: entry.description } : {}),
    capabilities: [...entry.capabilities],
    ...(entry.defaultParams ? { defaultParams: structuredClone(entry.defaultParams) } : {}),
    isDefault: defaults[entry.category] === entry.alias,
    isPreset: entry.isPreset,
  }
}

type KVContext = Pick<PluginContext, 'kv' | 'logger'>

/**
 * 惰性读取配置：KV 未写入时直接返回内置默认配置，不触发任何 KV 写操作。
 */
export async function loadConfig(ctx: KVContext): Promise<LoadedConfig> {
  let raw: string | null
  try {
    raw = await ctx.kv.get(CONFIG_KEY)
  } catch (err) {
    ctx.logger.warn('读取 Workers AI 配置失败，回退默认配置', {
      error: err instanceof Error ? err.message : String(err),
    })
    return { config: createDefaultConfig(), stored: false, corrupt: true }
  }

  if (raw === null) {
    return { config: createDefaultConfig(), stored: false, corrupt: false }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    ctx.logger.warn('Workers AI 配置 JSON 损坏，回退默认配置')
    return { config: createDefaultConfig(), stored: true, corrupt: true }
  }

  if (!isRecord(parsed)) {
    ctx.logger.warn('Workers AI 配置格式非法，回退默认配置')
    return { config: createDefaultConfig(), stored: true, corrupt: true }
  }

  return { config: normalizeConfig(parsed), stored: true, corrupt: false }
}

export async function saveConfig(ctx: KVContext, config: StoredConfig): Promise<StoredConfig> {
  const normalized: StoredConfig = {
    ...normalizeConfig(config),
    version: Math.max(1, config.version),
  }
  await ctx.kv.put(CONFIG_KEY, normalized)
  return normalized
}

export async function resetConfig(ctx: KVContext): Promise<StoredConfig> {
  await ctx.kv.delete(CONFIG_KEY)
  return createDefaultConfig()
}

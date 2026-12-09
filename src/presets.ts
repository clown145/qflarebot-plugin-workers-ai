import { WorkersAIError, type ModelAdapter, type ModelCapability, type ModelCategory } from './contract.js'

/**
 * 显式排除 Cloudflare 已退役 / 不可用的旧模型 ID，防止误写回内置预设。
 */
type RetiredModelIds =
  | '@cf/myshell-ai/melotts'
  | '@cf/runwayml/stable-diffusion-v1-5-img2img'
  | '@cf/runwayml/stable-diffusion-v1-5-inpainting'
  | '@cf/bytedance/stable-diffusion-xl-lightning'
  | '@cf/stabilityai/stable-diffusion-xl-base-1.0'
  | '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b'
  | '@cf/google/gemma-3-12b-it'

/**
 * 编译期强校验的预设模型 ID 类型：直接基于 `@cloudflare/workers-types` 的 `keyof AiModels`，
 * 显式排除已下线旧模型。
 */
export type PresetModelId = Exclude<keyof AiModels, RetiredModelIds>

export interface ModelPreset {
  alias: string
  modelId: PresetModelId
  category: ModelCategory
  adapter: ModelAdapter
  label: string
  description: string
  capabilities: ModelCapability[]
  defaultParams?: Record<string, unknown>
  defaultEnabled: boolean
  isCategoryDefault?: boolean
}

export const CATEGORY_META: Record<
  ModelCategory,
  { label: string; shortLabel: string; adapters: readonly ModelAdapter[]; defaultAdapter: ModelAdapter }
> = {
  chat: {
    label: '对话 / LLM',
    shortLabel: '对话',
    adapters: ['chat'],
    defaultAdapter: 'chat',
  },
  image: {
    label: '文生图',
    shortLabel: '生图',
    adapters: ['image-flux', 'image-flux2', 'image-sdxl'],
    defaultAdapter: 'image-flux',
  },
  'image-edit': {
    label: '改图 / 局部重绘',
    shortLabel: '改图',
    adapters: ['edit-flux2', 'edit-img2img', 'edit-inpainting', 'edit-b64'],
    defaultAdapter: 'edit-flux2',
  },
  stt: {
    label: '语音识别 (STT)',
    shortLabel: '识别',
    adapters: ['stt-whisper-b64', 'stt-whisper-bytes', 'stt-deepgram'],
    defaultAdapter: 'stt-whisper-b64',
  },
  tts: {
    label: '语音合成 (TTS)',
    shortLabel: '合成',
    adapters: ['tts-aura', 'tts-melotts'],
    defaultAdapter: 'tts-aura',
  },
  embedding: {
    label: '文本向量',
    shortLabel: '向量',
    adapters: ['embedding'],
    defaultAdapter: 'embedding',
  },
}

export const ADAPTER_LABELS: Record<ModelAdapter, string> = {
  chat: 'Chat 通用（兼容 OpenAI / Legacy 响应）',
  'image-flux': 'FLUX.1（JSON base64 返回，仅 prompt + steps [1–8]）',
  'image-flux2': 'FLUX.2（Multipart FormData 输入，JSON base64 返回）',
  'image-sdxl': 'SDXL / Leonardo（Phoenix [1–50] / Lucid Origin [1–40] / SDXL [1–20]，自动适配返回格式）',
  'edit-flux2': 'FLUX.2 改图（Multipart input_image_0 + prompt，JSON base64 返回）',
  'edit-img2img': '兼容图生图（image_b64 参数，用于自定义模型）',
  'edit-inpainting': '兼容局部重绘（image + mask 字节数组，用于自定义模型）',
  'edit-b64': 'Base64 改图（image_b64 参数，用于自定义模型）',
  'stt-whisper-b64': 'Whisper Turbo（audio Base64 字符串 + language / vad_filter）',
  'stt-whisper-bytes': 'Whisper 基础版（audio 字节数组）',
  'stt-deepgram': 'Deepgram Nova（audio 流 + contentType）',
  'tts-aura': 'Deepgram Aura（text + speaker + encoding/container，原生二进制音频响应）',
  'tts-melotts': '兼容 MeloTTS（prompt + lang，用于自定义模型）',
  embedding: '文本向量（text -> data[][]）',
}

/**
 * 精选 Cloudflare Workers AI 现役官方模型预设目录。
 * 所有 modelId 均受 `PresetModelId` 编译期校验，每个主要类别默认启用至少 1 个推荐模型。
 */
export const MODEL_PRESETS: readonly ModelPreset[] = [
  // ---- 对话 / LLM ----
  {
    alias: 'llama-3.3-70b',
    modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    category: 'chat',
    adapter: 'chat',
    label: 'Llama 3.3 70B FP8 Fast',
    description: 'Meta 70B 量化高速版，综合问答与工具调用均衡，适合默认主力对话',
    capabilities: ['text', 'tools', 'json'],
    defaultParams: { max_tokens: 1024 },
    defaultEnabled: true,
    isCategoryDefault: true,
  },
  {
    alias: 'llama-3.1-8b',
    modelId: '@cf/meta/llama-3.1-8b-instruct-fp8',
    category: 'chat',
    adapter: 'chat',
    label: 'Llama 3.1 8B FP8',
    description: '轻量低延迟 FP8 量化版，Neurons 消耗低，适合高并发摘要与轻量指令',
    capabilities: ['text', 'json'],
    defaultParams: { max_tokens: 1024 },
    defaultEnabled: true,
  },
  {
    alias: 'gemma-4-26b',
    modelId: '@cf/google/gemma-4-26b-a4b-it',
    category: 'chat',
    adapter: 'chat',
    label: 'Gemma 4 26B A4B IT',
    description: 'Google 多模态 MoE 模型（4B 激活参数），原生支持图文理解、推理与工具调用',
    capabilities: ['text', 'vision', 'tools', 'json', 'reasoning'],
    defaultParams: { max_tokens: 1024 },
    defaultEnabled: true,
  },
  {
    alias: 'qwen-coder-32b',
    modelId: '@cf/qwen/qwen2.5-coder-32b-instruct',
    category: 'chat',
    adapter: 'chat',
    label: 'Qwen 2.5 Coder 32B',
    description: '代码生成、解释与结构化输出表现强，支持工具调用与中文理解',
    capabilities: ['text', 'tools', 'json'],
    defaultParams: { max_tokens: 2048 },
    defaultEnabled: false,
  },
  {
    alias: 'qwen3-30b',
    modelId: '@cf/qwen/qwen3-30b-a3b-fp8',
    category: 'chat',
    adapter: 'chat',
    label: 'Qwen 3 30B A3B FP8',
    description: '通义千问 3 MoE 推理模型，支持复杂逻辑推理、工具调用与多语言对话',
    capabilities: ['text', 'tools', 'json', 'reasoning'],
    defaultParams: { max_tokens: 2048 },
    defaultEnabled: false,
  },

  // ---- 文生图 ----
  {
    alias: 'flux-schnell',
    modelId: '@cf/black-forest-labs/flux-1-schnell',
    category: 'image',
    adapter: 'image-flux',
    label: 'FLUX.1 [schnell]',
    description: 'Black Forest Labs 极速文生图模型，4 步即可出图，质量出色且开销低',
    capabilities: ['image'],
    defaultParams: { steps: 4 },
    defaultEnabled: true,
    isCategoryDefault: true,
  },
  {
    alias: 'flux-2-klein',
    modelId: '@cf/black-forest-labs/flux-2-klein-9b',
    category: 'image',
    adapter: 'image-flux2',
    label: 'FLUX.2 [klein] 9B',
    description: 'Black Forest Labs 新一代 FLUX.2 蒸馏模型，支持宽高定制与高质量快速出图',
    capabilities: ['image'],
    defaultParams: { width: 1024, height: 1024 },
    defaultEnabled: true,
  },
  {
    alias: 'lucid-origin',
    modelId: '@cf/leonardo/lucid-origin',
    category: 'image',
    adapter: 'image-sdxl',
    label: 'Leonardo Lucid Origin',
    description: 'Leonardo 现役高细节文生图模型，支持宽高、步数与引导系数调节',
    capabilities: ['image'],
    defaultParams: { num_steps: 20, guidance: 4.5 },
    defaultEnabled: false,
  },
  {
    alias: 'phoenix-1.0',
    modelId: '@cf/leonardo/phoenix-1.0',
    category: 'image',
    adapter: 'image-sdxl',
    label: 'Leonardo Phoenix 1.0',
    description: 'Leonardo 提示词遵循能力出色的文生图模型，支持负面提示词',
    capabilities: ['image'],
    defaultParams: { num_steps: 20, guidance: 2 },
    defaultEnabled: false,
  },

  // ---- 改图 / 图像编辑 ----
  {
    alias: 'flux-2-klein-edit',
    modelId: '@cf/black-forest-labs/flux-2-klein-9b',
    category: 'image-edit',
    adapter: 'edit-flux2',
    label: 'FLUX.2 [klein] 9B 改图',
    description: '基于原图（input_image_0）与自然语言指令快速重绘、换装与风格迁移',
    capabilities: ['image-edit'],
    defaultParams: { width: 1024, height: 1024 },
    defaultEnabled: true,
    isCategoryDefault: true,
  },
  {
    alias: 'flux-2-dev-edit',
    modelId: '@cf/black-forest-labs/flux-2-dev',
    category: 'image-edit',
    adapter: 'edit-flux2',
    label: 'FLUX.2 [dev] 改图',
    description: 'FLUX.2 完整版高质量图像编辑模型，支持自定义采样步数与精细构图控制',
    capabilities: ['image-edit'],
    defaultParams: { width: 1024, height: 1024, steps: 20 },
    defaultEnabled: false,
  },

  // ---- 语音识别 (STT) ----
  {
    alias: 'whisper-turbo',
    modelId: '@cf/openai/whisper-large-v3-turbo',
    category: 'stt',
    adapter: 'stt-whisper-b64',
    label: 'Whisper Large v3 Turbo',
    description: '高速多语言语音转文字，支持 VAD 静音过滤与分段时间戳',
    capabilities: ['stt'],
    defaultEnabled: true,
    isCategoryDefault: true,
  },
  {
    alias: 'whisper',
    modelId: '@cf/openai/whisper',
    category: 'stt',
    adapter: 'stt-whisper-bytes',
    label: 'Whisper',
    description: '经典通用 Whisper 模型，使用字节数组输入音频',
    capabilities: ['stt'],
    defaultEnabled: false,
  },
  {
    alias: 'nova-3',
    modelId: '@cf/deepgram/nova-3',
    category: 'stt',
    adapter: 'stt-deepgram',
    label: 'Deepgram Nova 3',
    description: 'Deepgram 新一代高精度语音识别模型，支持多语种自动检测与智能标点',
    capabilities: ['stt'],
    defaultEnabled: false,
  },

  // ---- 语音合成 (TTS) ----
  {
    alias: 'aura-2-en',
    modelId: '@cf/deepgram/aura-2-en',
    category: 'tts',
    adapter: 'tts-aura',
    label: 'Deepgram Aura 2 (EN)',
    description: 'Deepgram 新一代英语自然人声合成，支持多音色（luna / thalia / apollo / orion 等）与多封装格式',
    capabilities: ['tts'],
    defaultParams: { speaker: 'luna', encoding: 'mp3' },
    defaultEnabled: true,
    isCategoryDefault: true,
  },
  {
    alias: 'aura-1',
    modelId: '@cf/deepgram/aura-1',
    category: 'tts',
    adapter: 'tts-aura',
    label: 'Deepgram Aura 1',
    description: '低延迟英语语音合成，支持 luna / asteria / orion 等经典音色',
    capabilities: ['tts'],
    defaultParams: { speaker: 'luna', encoding: 'mp3' },
    defaultEnabled: false,
  },
  {
    alias: 'aura-2-es',
    modelId: '@cf/deepgram/aura-2-es',
    category: 'tts',
    adapter: 'tts-aura',
    label: 'Deepgram Aura 2 (ES)',
    description: 'Deepgram 西班牙语自然人声合成，支持 celeste / nestor / diana 等音色',
    capabilities: ['tts'],
    defaultParams: { speaker: 'celeste', encoding: 'mp3' },
    defaultEnabled: false,
  },

  // ---- 文本向量 ----
  {
    alias: 'bge-m3',
    modelId: '@cf/baai/bge-m3',
    category: 'embedding',
    adapter: 'embedding',
    label: 'BGE-M3 (多语言)',
    description: '智源研究院多语言向量模型（1024 维），中英文语义检索表现优秀',
    capabilities: ['embedding'],
    defaultEnabled: true,
    isCategoryDefault: true,
  },
  {
    alias: 'bge-base-en',
    modelId: '@cf/baai/bge-base-en-v1.5',
    category: 'embedding',
    adapter: 'embedding',
    label: 'BGE Base EN v1.5',
    description: '轻量英文文本向量模型（768 维），速度更快、成本更低',
    capabilities: ['embedding'],
    defaultEnabled: false,
  },
]

const PRESET_BY_CAT_AND_MODEL = new Map<string, ModelPreset>()
const PRESET_BY_MODEL_ID = new Map<string, ModelPreset>()
for (const preset of MODEL_PRESETS) {
  PRESET_BY_CAT_AND_MODEL.set(`${preset.category}:${preset.modelId}`, preset)
  if (!PRESET_BY_MODEL_ID.has(preset.modelId)) {
    PRESET_BY_MODEL_ID.set(preset.modelId, preset)
  }
}

/** 仅支持 WebSocket 实时连接的模型（不支持同步 RPC 适配器调用） */
export function isWebSocketOnlyModel(modelId: string): boolean {
  return modelId.trim().toLowerCase() === '@cf/deepgram/flux'
}

export function findPresetByModelId(modelId: string, category?: ModelCategory): ModelPreset | undefined {
  if (category !== undefined) {
    return PRESET_BY_CAT_AND_MODEL.get(`${category}:${modelId}`)
  }
  return PRESET_BY_MODEL_ID.get(modelId)
}

/** 根据类别与模型 ID 推断最合适的适配器（用于直接传 @cf/... 透传调用或目录导入） */
export function inferAdapter(category: ModelCategory, modelId: string): ModelAdapter {
  if (isWebSocketOnlyModel(modelId)) {
    throw new WorkersAIError(
      'unsupported',
      `模型 ${modelId} 仅支持 WebSocket 实时流式连接，不支持同步适配器调用`,
      { model: modelId },
    )
  }
  const preset = findPresetByModelId(modelId, category)
  if (preset) return preset.adapter
  const lower = modelId.toLowerCase()
  switch (category) {
    case 'chat':
      return 'chat'
    case 'image':
      if (lower.includes('flux-2')) return 'image-flux2'
      return lower.includes('flux') ? 'image-flux' : 'image-sdxl'
    case 'image-edit':
      if (lower.includes('flux-2')) return 'edit-flux2'
      return lower.includes('inpaint') ? 'edit-inpainting' : 'edit-img2img'
    case 'stt':
      if (lower.includes('nova')) return 'stt-deepgram'
      return lower.includes('turbo') || lower.includes('large-v3') ? 'stt-whisper-b64' : 'stt-whisper-bytes'
    case 'tts':
      return lower.includes('melo') ? 'tts-melotts' : 'tts-aura'
    case 'embedding':
      return 'embedding'
  }
}

export function defaultCapabilitiesFor(category: ModelCategory, adapter: ModelAdapter): ModelCapability[] {
  switch (category) {
    case 'chat':
      return ['text']
    case 'image':
      return ['image']
    case 'image-edit':
      return adapter === 'edit-inpainting' ? ['image-edit', 'inpainting'] : ['image-edit']
    case 'stt':
      return ['stt']
    case 'tts':
      return ['tts']
    case 'embedding':
      return ['embedding']
  }
}

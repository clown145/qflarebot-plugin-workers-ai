import type { ModelAdapter, ModelCapability, ModelCategory } from './contract.js'

export interface ModelPreset {
  alias: string
  modelId: string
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
    adapters: ['image-flux', 'image-sdxl'],
    defaultAdapter: 'image-flux',
  },
  'image-edit': {
    label: '改图 / 局部重绘',
    shortLabel: '改图',
    adapters: ['edit-img2img', 'edit-inpainting', 'edit-b64'],
    defaultAdapter: 'edit-img2img',
  },
  stt: {
    label: '语音识别 (STT)',
    shortLabel: '识别',
    adapters: ['stt-whisper-b64', 'stt-whisper-bytes'],
    defaultAdapter: 'stt-whisper-b64',
  },
  tts: {
    label: '语音合成 (TTS)',
    shortLabel: '合成',
    adapters: ['tts-melotts', 'tts-aura'],
    defaultAdapter: 'tts-melotts',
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
  'image-flux': 'Flux（JSON base64 返回，steps 参数）',
  'image-sdxl': 'SDXL / Lightning（二进制流返回，num_steps 参数）',
  'edit-img2img': 'SD 图生图（image 字节数组，二进制流返回）',
  'edit-inpainting': 'SD 局部重绘（image + mask 字节数组）',
  'edit-b64': 'Base64 改图（image_b64 参数）',
  'stt-whisper-b64': 'Whisper Turbo（audio Base64 字符串）',
  'stt-whisper-bytes': 'Whisper 基础版（audio 字节数组）',
  'tts-melotts': 'MeloTTS（prompt + lang，JSON audio 返回）',
  'tts-aura': 'Deepgram Aura（text + speaker，音频流返回）',
  embedding: 'BGE 向量（text -> data[][]）',
}

/**
 * 精选 Cloudflare Workers AI 官方模型预设目录。
 * 每个主要类别默认启用至少 1 个推荐模型并设为该类别默认别名。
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
    modelId: '@cf/meta/llama-3.1-8b-instruct-fast',
    category: 'chat',
    adapter: 'chat',
    label: 'Llama 3.1 8B Fast',
    description: '轻量低延迟、Neurons 消耗低，适合高并发摘要与轻量指令',
    capabilities: ['text', 'json'],
    defaultParams: { max_tokens: 1024 },
    defaultEnabled: true,
  },
  {
    alias: 'qwen-coder-32b',
    modelId: '@cf/qwen/qwen2.5-coder-32b-instruct',
    category: 'chat',
    adapter: 'chat',
    label: 'Qwen 2.5 Coder 32B',
    description: '代码生成、解释与结构化输出表现强，中文理解优秀',
    capabilities: ['text', 'json'],
    defaultParams: { max_tokens: 2048 },
    defaultEnabled: false,
  },
  {
    alias: 'gemma-3-12b',
    modelId: '@cf/google/gemma-3-12b-it',
    category: 'chat',
    adapter: 'chat',
    label: 'Gemma 3 12B IT',
    description: 'Google 多模态对话模型，支持图文理解与多语言对话',
    capabilities: ['text', 'vision', 'json'],
    defaultParams: { max_tokens: 1024 },
    defaultEnabled: false,
  },
  {
    alias: 'deepseek-r1-32b',
    modelId: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
    category: 'chat',
    adapter: 'chat',
    label: 'DeepSeek R1 Distill Qwen 32B',
    description: '支持深度思考链路输出，适合复杂推理与数学/逻辑任务',
    capabilities: ['text', 'reasoning'],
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
    description: 'Black Forest Labs 极速文生图模型，4 步即可出图，质量出色',
    capabilities: ['image'],
    defaultParams: { steps: 4 },
    defaultEnabled: true,
    isCategoryDefault: true,
  },
  {
    alias: 'sdxl-lightning',
    modelId: '@cf/bytedance/stable-diffusion-xl-lightning',
    category: 'image',
    adapter: 'image-sdxl',
    label: 'SDXL Lightning',
    description: '字节跳动蒸馏加速版 SDXL，4 步极速生成，支持负面提示词',
    capabilities: ['image'],
    defaultParams: { num_steps: 4 },
    defaultEnabled: true,
  },
  {
    alias: 'sdxl-base',
    modelId: '@cf/stabilityai/stable-diffusion-xl-base-1.0',
    category: 'image',
    adapter: 'image-sdxl',
    label: 'SDXL Base 1.0',
    description: '经典 Stable Diffusion XL 基础模型，支持宽高、步数与引导系数',
    capabilities: ['image'],
    defaultParams: { num_steps: 20, guidance: 7.5 },
    defaultEnabled: false,
  },

  // ---- 改图 / 局部重绘 ----
  {
    alias: 'sd-img2img',
    modelId: '@cf/runwayml/stable-diffusion-v1-5-img2img',
    category: 'image-edit',
    adapter: 'edit-img2img',
    label: 'SD 1.5 Img2Img',
    description: '基于原图与提示词进行风格迁移与重绘，通过 strength 控制变化幅度',
    capabilities: ['image-edit'],
    defaultParams: { strength: 0.75, num_steps: 20 },
    defaultEnabled: true,
    isCategoryDefault: true,
  },
  {
    alias: 'sd-inpainting',
    modelId: '@cf/runwayml/stable-diffusion-v1-5-inpainting',
    category: 'image-edit',
    adapter: 'edit-inpainting',
    label: 'SD 1.5 Inpainting',
    description: '配合遮罩图（mask）对原图指定区域进行局部替换与修补',
    capabilities: ['image-edit', 'inpainting'],
    defaultParams: { strength: 0.85, num_steps: 20 },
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

  // ---- 语音合成 (TTS) ----
  {
    alias: 'melotts',
    modelId: '@cf/myshell-ai/melotts',
    category: 'tts',
    adapter: 'tts-melotts',
    label: 'MeloTTS',
    description: '多语言语音合成，原生支持中文（zh）、英文（en）、日文（jp）等',
    capabilities: ['tts'],
    defaultParams: { lang: 'zh' },
    defaultEnabled: true,
    isCategoryDefault: true,
  },
  {
    alias: 'aura-1',
    modelId: '@cf/deepgram/aura-1',
    category: 'tts',
    adapter: 'tts-aura',
    label: 'Deepgram Aura 1',
    description: '低延迟英语自然人声合成，支持多音色（luna / asteria / orion 等）',
    capabilities: ['tts'],
    defaultParams: { speaker: 'luna', encoding: 'mp3' },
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

const PRESET_BY_MODEL_ID = new Map<string, ModelPreset>(MODEL_PRESETS.map((p) => [p.modelId, p]))

export function findPresetByModelId(modelId: string): ModelPreset | undefined {
  return PRESET_BY_MODEL_ID.get(modelId)
}

/** 根据类别与模型 ID 推断最合适的适配器（用于直接传 @cf/... 透传调用） */
export function inferAdapter(category: ModelCategory, modelId: string): ModelAdapter {
  const preset = PRESET_BY_MODEL_ID.get(modelId)
  if (preset && preset.category === category) return preset.adapter
  const lower = modelId.toLowerCase()
  switch (category) {
    case 'chat':
      return 'chat'
    case 'image':
      return lower.includes('flux') ? 'image-flux' : 'image-sdxl'
    case 'image-edit':
      return lower.includes('inpaint') ? 'edit-inpainting' : 'edit-img2img'
    case 'stt':
      return lower.includes('turbo') || lower.includes('large-v3') ? 'stt-whisper-b64' : 'stt-whisper-bytes'
    case 'tts':
      return lower.includes('aura') ? 'tts-aura' : 'tts-melotts'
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

import { WorkersAIError, type ModelAdapter, type ModelCapability, type ModelCategory } from './contract.js'

export const CATEGORY_META: Record<
  ModelCategory,
  {
    label: string
    shortLabel: string
    adapters: readonly ModelAdapter[]
    defaultAdapter: ModelAdapter
    capabilities: readonly ModelCapability[]
  }
> = {
  chat: {
    label: '对话 / LLM',
    shortLabel: '对话',
    adapters: ['chat'],
    defaultAdapter: 'chat',
    capabilities: ['text', 'vision', 'tools', 'json', 'reasoning'],
  },
  image: {
    label: '文生图',
    shortLabel: '生图',
    adapters: ['image-flux', 'image-flux2', 'image-sdxl'],
    defaultAdapter: 'image-flux',
    capabilities: ['image'],
  },
  'image-edit': {
    label: '改图 / 局部重绘',
    shortLabel: '改图',
    adapters: ['edit-flux2', 'edit-img2img', 'edit-inpainting', 'edit-b64'],
    defaultAdapter: 'edit-flux2',
    capabilities: ['image-edit', 'inpainting'],
  },
  stt: {
    label: '语音识别 (STT)',
    shortLabel: '识别',
    adapters: ['stt-whisper-b64', 'stt-whisper-bytes', 'stt-deepgram'],
    defaultAdapter: 'stt-whisper-b64',
    capabilities: ['stt'],
  },
  tts: {
    label: '语音合成 (TTS)',
    shortLabel: '合成',
    adapters: ['tts-aura', 'tts-melotts'],
    defaultAdapter: 'tts-aura',
    capabilities: ['tts'],
  },
  embedding: {
    label: '文本向量',
    shortLabel: '向量',
    adapters: ['embedding'],
    defaultAdapter: 'embedding',
    capabilities: ['embedding'],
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

/** 仅支持 WebSocket 实时连接的模型（不支持同步 RPC 适配器调用） */
export function isWebSocketOnlyModel(modelId: string): boolean {
  return modelId.trim().toLowerCase() === '@cf/deepgram/flux'
}

/** 判断对话模型是否为带思考/推理输出的模型族 */
export function isThinkingChatModel(modelId: string): boolean {
  return /gemma-4|qwen3|qwq|deepseek-r1|gpt-oss|kimi-k2|glm-4\.7|nemotron-3/i.test(modelId)
}

/** 根据类别与模型 ID 推断最合适的协议适配器（用于直接传 @cf/... 透传调用或目录启用） */
export function inferAdapter(category: ModelCategory, modelId: string): ModelAdapter {
  if (isWebSocketOnlyModel(modelId)) {
    throw new WorkersAIError(
      'unsupported',
      `模型 ${modelId} 仅支持 WebSocket 实时流式连接，不支持同步适配器调用`,
      { model: modelId },
    )
  }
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

/**
 * 基于协议与适配器推断推荐默认参数（纯协议约定，不依赖静态模型目录）。
 */
export function inferDefaultParams(
  category: ModelCategory,
  adapter: ModelAdapter,
  modelId: string,
): Record<string, unknown> | undefined {
  const lower = modelId.toLowerCase()
  if (category === 'chat') {
    return { max_tokens: 1024 }
  }
  if (adapter === 'image-flux') {
    return { steps: 4 }
  }
  if (adapter === 'image-flux2' || adapter === 'edit-flux2') {
    return { width: 1024, height: 1024 }
  }
  if (adapter === 'tts-aura') {
    return {
      speaker: lower.includes('aura-2-es') ? 'celeste' : 'luna',
      encoding: 'mp3',
    }
  }
  return undefined
}

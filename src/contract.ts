/**
 * qflarebot-plugin-workers-ai 对外公开的服务契约（零运行时依赖）。
 *
 * 其他插件在 `definePlugin` 中声明：
 *   `depends: { 'workers-ai': 'optional' }`（或 `'*'`）
 * 然后通过 `ctx.service<WorkersAIService>('workers-ai')` 调用 Workers AI 能力。
 */

export type ModelCategory = 'chat' | 'image' | 'image-edit' | 'stt' | 'tts' | 'embedding'

export const MODEL_CATEGORIES: readonly ModelCategory[] = [
  'chat',
  'image',
  'image-edit',
  'stt',
  'tts',
  'embedding',
] as const

export type ModelAdapter =
  | 'chat'
  | 'image-flux'
  | 'image-flux2'
  | 'image-sdxl'
  | 'edit-flux2'
  | 'edit-img2img'
  | 'edit-inpainting'
  | 'edit-b64'
  | 'stt-whisper-b64'
  | 'stt-whisper-bytes'
  | 'stt-deepgram'
  | 'tts-melotts'
  | 'tts-aura'
  | 'embedding'

export type ModelCapability =
  | 'text'
  | 'vision'
  | 'tools'
  | 'json'
  | 'reasoning'
  | 'image'
  | 'image-edit'
  | 'inpainting'
  | 'stt'
  | 'tts'
  | 'embedding'

export type WorkersAIErrorCode =
  | 'unbound'
  | 'disabled'
  | 'unknown_model'
  | 'bad_request'
  | 'unsupported'
  | 'upstream'
  | 'bad_response'
  | 'timeout'
  | 'ssrf_blocked'

export interface WorkersAIErrorOptions {
  model?: string
  alias?: string
  status?: number
  detail?: string
  cause?: unknown
}

/**
 * 服务统一抛出的错误。跨插件可能无法 `instanceof`，调用方优先检查 `err.code`。
 */
export class WorkersAIError extends Error {
  readonly code: WorkersAIErrorCode
  readonly model?: string
  readonly alias?: string
  readonly status?: number
  readonly detail?: string

  constructor(code: WorkersAIErrorCode, message: string, options: WorkersAIErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'WorkersAIError'
    this.code = code
    if (options.model) this.model = options.model
    if (options.alias) this.alias = options.alias
    if (options.status !== undefined) this.status = options.status
    if (options.detail) this.detail = options.detail
  }
}

export interface WorkersAIModelInfo {
  alias: string
  modelId: string
  category: ModelCategory
  adapter: ModelAdapter
  label: string
  description?: string
  capabilities: ModelCapability[]
  defaultParams?: Record<string, unknown>
  isDefault: boolean
  isPreset: boolean
}

export interface WorkersAIStatus {
  /** Worker 环境是否绑定了 ctx.ai */
  bound: boolean
  /** 插件全局开关是否启用 */
  enabled: boolean
  /** 是否允许直接按 @cf/... 或 @hf/... 模型 ID 调用未登记的模型 */
  allowArbitraryModels: boolean
  /** 默认单次调用超时（毫秒） */
  defaultTimeoutMs: number
  /** 每个类别的默认别名（为空字符串表示暂无默认） */
  defaults: Record<ModelCategory, string>
  /** 每个类别当前已启用的模型数量 */
  enabledCount: Record<ModelCategory, number>
  /** 全部已启用模型数量 */
  totalEnabled: number
}

// ---------- 二进制媒体输入（改图 / 语音识别） ----------

/**
 * 支持直接传：
 * - `Uint8Array` / `ArrayBuffer`
 * - `string`：以 `https://` 或 `http://` 开头按 URL 处理（仅放行公网 HTTPS），其余按 Base64 / Data URI 处理
 * - 显式对象：`{ base64 }` / `{ url }` / `{ bytes }`
 */
export type BinaryInput =
  | Uint8Array
  | ArrayBuffer
  | string
  | { base64: string; contentType?: string }
  | { url: string }
  | { bytes: Uint8Array | ArrayBuffer; contentType?: string }

// ---------- 对话 / Chat（与 qflarebot-plugin-llm 的消息与工具形状兼容） ----------

export type WorkersAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; url?: string; data?: string; media_type?: string; detail?: 'auto' | 'low' | 'high' }
  | { type: 'audio'; url?: string; data?: string; media_type?: string; format?: string }
  | { type: 'file'; url?: string; data?: string; media_type?: string; filename?: string }

export type WorkersAIMessageContent = string | WorkersAIContentPart[]

export interface WorkersAIToolDefinition {
  name: string
  description?: string
  parameters: Record<string, unknown>
}

export type WorkersAIToolChoice = 'auto' | 'none' | 'required' | { name: string }

export interface WorkersAIToolCall {
  id: string
  name: string
  /** 统一序列化为 JSON 字符串 */
  arguments: string
}

export type WorkersAIChatRole = 'system' | 'user' | 'assistant' | 'tool'

export interface WorkersAIChatMessage {
  role: WorkersAIChatRole
  content?: WorkersAIMessageContent
  tool_calls?: WorkersAIToolCall[]
  tool_call_id?: string
  is_error?: boolean
  reasoning?: string
}

export interface WorkersAIChatRequest {
  /** 模型别名或（在允许透传时）完整 @cf/... / @hf/... 模型 ID；省略时使用 chat 类别默认别名 */
  model?: string
  messages: WorkersAIChatMessage[]
  tools?: WorkersAIToolDefinition[]
  tool_choice?: WorkersAIToolChoice
  temperature?: number
  max_tokens?: number
  top_p?: number
  /** 请求 JSON 对象输出 */
  json?: boolean
  timeout_ms?: number
  /** 透传额外上游参数；不覆盖核心 messages 字段 */
  extra_body?: Record<string, unknown>
}

export interface WorkersAIUsage {
  input_tokens?: number
  output_tokens?: number
  total_tokens?: number
}

export type WorkersAIFinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'other'

export interface WorkersAIChatResult {
  text: string
  reasoning?: string
  tool_calls?: WorkersAIToolCall[]
  finish_reason?: WorkersAIFinishReason
  alias: string
  model: string
  usage?: WorkersAIUsage
  latency_ms: number
}

// ---------- 文生图 / 图生图 ----------

export interface WorkersAIImageRequest {
  model?: string
  prompt: string
  negative_prompt?: string
  width?: number
  height?: number
  steps?: number
  guidance?: number
  seed?: number
  timeout_ms?: number
  extra_body?: Record<string, unknown>
}

export interface WorkersAIImageEditRequest {
  model?: string
  prompt: string
  image: BinaryInput
  mask?: BinaryInput
  negative_prompt?: string
  strength?: number
  width?: number
  height?: number
  steps?: number
  guidance?: number
  seed?: number
  timeout_ms?: number
  extra_body?: Record<string, unknown>
}

export interface WorkersAIImageResult {
  base64: string
  contentType: string
  byteSize: number
  alias: string
  model: string
  latency_ms: number
}

// ---------- 语音识别（STT） ----------

export interface WorkersAITranscribeSegment {
  id?: number
  start?: number
  end?: number
  text: string
}

export interface WorkersAITranscribeRequest {
  model?: string
  audio: BinaryInput
  language?: string
  prompt?: string
  initial_prompt?: string
  vad_filter?: boolean
  timeout_ms?: number
  extra_body?: Record<string, unknown>
}

export interface WorkersAITranscribeResult {
  text: string
  language?: string
  word_count?: number
  segments?: WorkersAITranscribeSegment[]
  alias: string
  model: string
  latency_ms: number
}

// ---------- 语音合成（TTS） ----------

export interface WorkersAISpeakRequest {
  model?: string
  text: string
  lang?: string
  speaker?: string
  voice?: string
  encoding?: string
  timeout_ms?: number
  extra_body?: Record<string, unknown>
}

export interface WorkersAISpeakResult {
  base64: string
  contentType: string
  byteSize: number
  alias: string
  model: string
  latency_ms: number
}

// ---------- 向量嵌入（Embedding） ----------

export interface WorkersAIEmbedRequest {
  model?: string
  text: string | string[]
  timeout_ms?: number
  extra_body?: Record<string, unknown>
}

export interface WorkersAIEmbedResult {
  vectors: number[][]
  dimensions: number
  alias: string
  model: string
  latency_ms: number
}

// ---------- 实时官方模型目录（ctx.ai.models()） ----------

export interface WorkersAICatalogItem {
  id: string
  modelId: string
  name: string
  description: string
  task: string
  category?: ModelCategory
  extraCategories?: ModelCategory[]
  recommendedAdapter?: ModelAdapter
  suggestedAlias: string
  capabilities: ModelCapability[]
  tags: string[]
  properties: Record<string, string>
  beta: boolean
  deprecated: boolean
  deprecationDate?: string
  configured?: boolean
}

export interface WorkersAIDiscoverModelsOptions {
  category?: ModelCategory
  search?: string
  hideExperimental?: boolean
  includeDeprecated?: boolean
}

// ---------- 连通性测试 ----------

export interface WorkersAIPingResult {
  ok: boolean
  category: ModelCategory
  alias?: string
  model?: string
  latency_ms: number
  detail?: string
  error?: string
  code?: WorkersAIErrorCode
}

// ---------- 服务接口 ----------

export interface WorkersAIService {
  readonly contractVersion: 1
  status(): Promise<WorkersAIStatus>
  listModels(category?: ModelCategory): Promise<WorkersAIModelInfo[]>
  discoverModels(opts?: WorkersAIDiscoverModelsOptions): Promise<WorkersAICatalogItem[]>
  resolve(category: ModelCategory, aliasOrModel?: string): Promise<WorkersAIModelInfo>
  chat(req: WorkersAIChatRequest): Promise<WorkersAIChatResult>
  generateImage(req: WorkersAIImageRequest): Promise<WorkersAIImageResult>
  editImage(req: WorkersAIImageEditRequest): Promise<WorkersAIImageResult>
  transcribe(req: WorkersAITranscribeRequest): Promise<WorkersAITranscribeResult>
  speak(req: WorkersAISpeakRequest): Promise<WorkersAISpeakResult>
  embed(req: WorkersAIEmbedRequest): Promise<WorkersAIEmbedResult>
  /**
   * 底层逃生舱：直接调用合法的 @cf/... 或 @hf/... 模型。
   * 受 `allowArbitraryModels` 开关约束：关闭时仅放行配置中已启用的模型，未登记模型将抛出 `code: 'disabled'`。
   */
  raw(model: string, input: Record<string, unknown>, opts?: { timeout_ms?: number }): Promise<unknown>
  ping(opts?: { category?: ModelCategory; model?: string }): Promise<WorkersAIPingResult>
}

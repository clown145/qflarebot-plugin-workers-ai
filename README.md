# qflarebot-plugin-workers-ai

QFlareBot 的 **Cloudflare Workers AI** 统一集成底座插件。基于 SDK 契约 v7 的 `ctx.ai` 绑定，集中管理对话（LLM）、文生图、改图 / 局部重绘、语音识别（STT）、语音合成（TTS）与文本向量（Embedding）六大类模型，提供独立的管理面板与在线测试台，并向其他插件统一导出 `workers-ai` 服务。

## 前置要求

- **QFlareBot 支持 SDK 契约 v7 及以上**（运行时向插件注入 `ctx.ai`）。
- Worker 已开启 Cloudflare Workers AI 绑定（默认绑定名为 `AI`）。未绑定时插件仍可正常安装和打开页面，会在面板与 `/wai` 指令中提示「未绑定」，调用服务时返回 `code: 'unbound'`。
- **免费额度提示**：Cloudflare Workers AI 免费套餐提供每日 **10,000 Neurons**，由同一机器人下所有插件共用；超出后按 Cloudflare 账号计费策略计费或限流。建议高频场景优先使用轻量模型（如 `llama-3.1-8b`、`sdxl-lightning`、`bge-base-en`）。

## 安装

在机器人管理面板打开「插件 → 添加插件 → 仓库链接」，粘贴本插件仓库地址，点击「预检」并确认安装构建。

安装生效后，侧栏「插件页面」会出现 **Workers AI** 独立管理页：

- **概览与测试**：查看 `ctx.ai` 绑定状态、各类别默认别名，在线测试对话、文生图预览、语音合成试听与文本向量。
- **模型管理**：一键启用/禁用内置精选模型、指定每个类别的默认别名，或新增自定义 `@cf/...` / `@hf/...` 模型并选择对应适配器。
- **设置与接入**：控制全局开关、默认超时时间、是否允许透传未登记的模型 ID，以及一键复制跨插件接入代码。

## 内置精选模型预设

插件采用惰性默认配置（未主动保存前不写入 KV），开箱即用：

| 类别 | 默认别名 | 默认模型 ID | 其他内置预设 |
| --- | --- | --- | --- |
| 对话 (`chat`) | `llama-3.3-70b` | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `llama-3.1-8b`、`qwen-coder-32b`、`gemma-3-12b`、`deepseek-r1-32b` |
| 文生图 (`image`) | `flux-schnell` | `@cf/black-forest-labs/flux-1-schnell` | `sdxl-lightning`、`sdxl-base` |
| 改图 (`image-edit`) | `sd-img2img` | `@cf/runwayml/stable-diffusion-v1-5-img2img` | `sd-inpainting` |
| 语音识别 (`stt`) | `whisper-turbo` | `@cf/openai/whisper-large-v3-turbo` | `whisper` |
| 语音合成 (`tts`) | `melotts` | `@cf/myshell-ai/melotts` | `aura-1` |
| 文本向量 (`embedding`) | `bge-m3` | `@cf/baai/bge-m3` | `bge-base-en` |

## 管理员指令

仅 Bot 管理员可用：

- `/wai`：查看 `ctx.ai` 绑定状态、服务开关与各类别启用模型数及默认别名。
- `/wai test [提示词]`：使用当前默认对话模型发起一次连通测试，返回耗时与回复摘要。

## 在其他插件中调用 `workers-ai` 服务

在调用方插件的 `definePlugin` 中声明可选依赖 `depends: { 'workers-ai': 'optional' }`（或必需依赖 `'*'`），通过 `ctx.service<WorkersAIService>('workers-ai')` 获取服务。所有类型与 `WorkersAIError` 均从插件入口导出，零运行时依赖。

```ts
import { definePlugin } from '@qqbot/sdk'
import type { WorkersAIService } from 'qflarebot-plugin-workers-ai'

export default definePlugin({
  name: 'demo-ai',
  depends: { 'workers-ai': 'optional' },
  commands: {
    ask: {
      async handler({ ctx, argText }) {
        let wai: WorkersAIService
        try {
          wai = ctx.service<WorkersAIService>('workers-ai')
        } catch {
          return '未安装或未启用 Workers AI 插件'
        }
        const res = await wai.chat({
          messages: [{ role: 'user', content: argText || '你好' }],
        })
        return res.text
      },
    },
  },
})
```

### 服务方法一览（`contractVersion: 1`）

```ts
// 1. 状态与模型发现
const st = await wai.status()
const imageModels = await wai.listModels('image')
const target = await wai.resolve('chat', 'llama-3.1-8b')

// 2. 对话（兼容 qflarebot-plugin-llm 的 messages / tools / tool_choice，统一归整 Legacy 与 OpenAI 响应）
const chat = await wai.chat({
  model: 'llama-3.3-70b', // 可省略，默认使用 chat 类别默认别名
  messages: [{ role: 'user', content: '用 JSON 返回今天适合听的 3 种音乐风格' }],
  json: true,
})

// 3. 文生图（自动适配 Flux JSON 与 SDXL 二进制流，统一返回 base64 + contentType）
const img = await wai.generateImage({
  model: 'flux-schnell',
  prompt: 'a cute fox in watercolor style',
  steps: 4,
})

// 4. 改图 / 局部重绘（支持 Uint8Array / Base64 / 公网 HTTPS URL，内置 SSRF 校验与 6 MiB 上限）
const edited = await wai.editImage({
  model: 'sd-img2img',
  prompt: 'cyberpunk neon style',
  image: { url: 'https://example.com/photo.png' },
  strength: 0.7,
})

// 5. 语音识别（自动适配 Whisper Turbo base64 与 Whisper 字节数组）
const stt = await wai.transcribe({
  audio: { base64: audioBase64 },
  language: 'zh',
  vad_filter: true,
})

// 6. 语音合成（自动适配 MeloTTS JSON 与 Deepgram Aura 音频流）
const tts = await wai.speak({
  model: 'melotts',
  text: '你好，欢迎使用 Workers AI',
  lang: 'zh',
})

// 7. 文本向量
const emb = await wai.embed({
  model: 'bge-m3',
  text: ['第一段文本', '第二段文本'],
})

// 8. 底层逃生舱与连通检测
const rawOut = await wai.raw('@cf/meta/m2m100-1.2b', { text: 'hello', target_lang: 'zh' })
const ping = await wai.ping({ category: 'chat' })
```

### 错误码说明

服务失败时统一抛出 `WorkersAIError`（跨插件请判断 `err.code`）：

| `code` | 含义 |
| --- | --- |
| `unbound` | Worker 未绑定 `ctx.ai` |
| `disabled` | 管理员在插件页面停用了服务 |
| `unknown_model` | 别名不存在、未启用、类别不匹配或未开启透传 |
| `bad_request` | 必填参数缺失或格式非法 |
| `unsupported` | 当前接口不支持的输入片段（如在对话中传音频/文件） |
| `ssrf_blocked` | 远程媒体 URL 被安全策略拦截（非 HTTPS、内网、回环或元数据地址） |
| `timeout` | 超出单次调用超时限制 |
| `upstream` | Workers AI 模型调用或远程媒体拉取失败 |
| `bad_response` | 模型返回结构异常或超出 6 MiB 体积上限 |

## 本地开发

开发环境使用 Node.js 22，将支持 SDK 契约 v7 的 QFlareBot 源码放在插件旁的 `../QFlareBot`：

```sh
(cd ../QFlareBot && pnpm install --frozen-lockfile --filter '@qqbot/plugin-cli...' && pnpm --filter '@qqbot/plugin-cli...' build)
npm install
npm run typecheck
npm run sync
npm test
```

## 许可证

[MIT](./LICENSE)

import { definePlugin } from '@qqbot/sdk'
import { MODEL_CATEGORIES, WorkersAIError } from './contract.js'
import { CATEGORY_META } from './presets.js'
import { createRoutes } from './routes.js'
import { createWorkersAIService } from './service.js'

export type * from './contract.js'
export { MODEL_CATEGORIES, WorkersAIError } from './contract.js'

function formatError(err: unknown): string {
  if (err instanceof WorkersAIError) return err.message
  if (err instanceof Error) return err.message
  return String(err)
}

function truncateText(text: string, maxLen = 240): string {
  const clean = text.trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen)}…`
}

export default definePlugin({
  name: 'workers-ai',
  displayName: 'Workers AI',
  description: 'Cloudflare Workers AI 统一集成底座：管理对话、生图、改图、语音与向量模型，对外提供 workers-ai 服务',
  apiVersion: 7,
  permissions: ['kv', 'net'],
  ui: { path: '/ui/', title: 'Workers AI', icon: 'cpu' },

  services: {
    'workers-ai': (ctx) => createWorkersAIService(ctx),
  },

  commands: {
    wai: {
      permission: 'bot_admin',
      description: '查看 Workers AI 状态与模型',
      usage: '/wai [test [提示词]]',
      async handler({ ctx, args, argText }) {
        // 插件自身不把 workers-ai 写进 depends，直接构造服务实例避免 ctx.service() 门禁拒绝
        const service = createWorkersAIService(ctx)
        const sub = args[0]?.toLowerCase()

        if (sub === 'test') {
          const prompt = argText.slice(args[0]!.length).trim() || '请用一句话回复：Workers AI 连通正常。'
          try {
            const res = await service.chat({
              messages: [{ role: 'user', content: prompt }],
              max_tokens: 128,
            })
            const snippet = truncateText(res.text) || '（模型返回空文本）'
            return [
              `Workers AI 测试成功（${res.latency_ms} ms）`,
              `模型：${res.alias} (${res.model})`,
              `回复：${snippet}`,
            ].join('\n')
          } catch (err) {
            return `Workers AI 测试失败：${formatError(err)}`
          }
        }

        const st = await service.status()
        const lines = [
          'Workers AI 状态',
          `AI 绑定：${st.bound ? '已绑定' : '未绑定（请检查 Worker AI 绑定）'}`,
          `服务开关：${st.enabled ? '已启用' : '已停用'}`,
          `透传未登记模型：${st.allowArbitraryModels ? '开启' : '关闭'}`,
          '',
        ]
        if (st.totalEnabled === 0) {
          lines.push(
            '已启用模型：暂无（0 个）',
            '请打开管理面板「插件页面 → Workers AI → 模型目录」，从 Cloudflare 官方实时目录启用所需模型并保存配置。',
          )
        } else {
          lines.push(`已启用模型（共 ${st.totalEnabled} 个）：`)
          for (const cat of MODEL_CATEGORIES) {
            const count = st.enabledCount[cat]
            const def = st.defaults[cat]
            const label = CATEGORY_META[cat].shortLabel
            lines.push(`- ${label}：${count} 个${def ? `（默认 ${def}）` : '（未设默认）'}`)
          }
          lines.push('', '发送 /wai test [提示词] 可进行对话连通测试。')
        }
        return lines.join('\n')
      },
    },
  },

  routes: createRoutes(),
})

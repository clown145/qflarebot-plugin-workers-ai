import { describe, expect, it, vi } from 'vitest'
import { createMockContext, runCommand } from '@qqbot/sdk/testing'
import { uint8ArrayToBase64 } from './binary.js'
import { createDefaultConfig } from './config.js'
import plugin from './index.js'
import { PAGE_HTML } from './page.js'
import { createRoutes } from './routes.js'

function findRoute(method: string, path: string) {
  const routes = createRoutes()
  const route = routes.find((r) => r.method === method && r.path === path)
  if (!route) throw new Error(`Route not found: ${method} ${path}`)
  return route
}

describe('admin routes & /wai command', () => {
  it('serves admin UI HTML and enforces auth: admin on every route', async () => {
    const routes = createRoutes()
    expect(routes.length).toBeGreaterThanOrEqual(9)
    for (const r of routes) {
      expect(r.auth).toBe('admin')
    }

    const ctx = createMockContext(plugin)
    const uiRoute = findRoute('GET', '/ui/*')
    const res = await uiRoute.handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/ui/'),
      params: { '*': '' },
      authenticated: true,
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    const html = await res.text()
    expect(html).toContain('/tokens.css')
    expect(html).toContain('/bridge.js')
  })

  it('PAGE_HTML follows QFlareBot UI safety rules, uses <dialog>, strict MIME/base64 checks, and live catalog UI', () => {
    expect(PAGE_HTML).toContain('href="/tokens.css"')
    expect(PAGE_HTML).toContain("from '/bridge.js'")
    expect(PAGE_HTML).toContain("bridge.setTitle('Workers AI')")
    expect(PAGE_HTML).toContain('bridge.setDirty?.(')
    // 禁止任何 innerHTML / insertAdjacentHTML / document.write 拼接
    expect(PAGE_HTML).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/i)
    // 禁止调用 sandbox 禁用的 window.confirm / alert / prompt，使用页内 <dialog>
    expect(PAGE_HTML).not.toMatch(/\b(?:window\.)?(?:confirm|alert|prompt)\s*\(/)
    expect(PAGE_HTML).toContain('<dialog id="confirmDialog"')
    // 严格图片/音频 MIME 白名单（禁止 svg）与 Base64 正则校验
    expect(PAGE_HTML).toContain('ALLOWED_IMAGE_MIMES')
    expect(PAGE_HTML).toContain('ALLOWED_AUDIO_MIMES')
    expect(PAGE_HTML).toContain('BASE64_PATTERN')
    expect(PAGE_HTML).not.toContain('image/svg+xml')
    // 实时官方模型目录面板
    expect(PAGE_HTML).toContain('id="fetchCatalogBtn"')
    expect(PAGE_HTML).toContain('/api/catalog')
    // 外链必须带 target="_blank" rel="noopener"
    const links = PAGE_HTML.match(/<a\b[^>]*>/g) ?? []
    for (const tag of links) {
      if (tag.includes('http')) {
        expect(tag).toContain('target="_blank"')
        expect(tag).toContain('rel="noopener"')
      }
    }
    // 解析内联 <script type="module"> 确保无转义/语法错误
    const match = /<script type="module">([\s\S]*?)<\/script>/.exec(PAGE_HTML)
    expect(match).not.toBeNull()
    const scriptBody = match![1]!.replace(/^\s*import\s+.*$/gm, '')
    expect(() => new Function(scriptBody)).not.toThrow()
  })

  it('handles GET /api/catalog with filters, validation, and unbound/unsupported errors', async () => {
    // 1) Unbound -> 503
    const unboundCtx = createMockContext(plugin)
    const unboundRes = await findRoute('GET', '/api/catalog').handler({
      ctx: unboundCtx,
      request: new Request('https://bot.example.com/p/workers-ai/api/catalog'),
      params: {},
      authenticated: true,
    })
    expect(unboundRes.status).toBe(503)

    // 2) Invalid category -> 400
    const badCatRes = await findRoute('GET', '/api/catalog').handler({
      ctx: unboundCtx,
      request: new Request('https://bot.example.com/p/workers-ai/api/catalog?category=invalid'),
      params: {},
      authenticated: true,
    })
    expect(badCatRes.status).toBe(400)

    // 3) Missing ai.models() -> 400 unsupported
    const noModelsCtx = createMockContext(plugin, { ai: { run: vi.fn() } as unknown as Ai })
    const unsupRes = await findRoute('GET', '/api/catalog').handler({
      ctx: noModelsCtx,
      request: new Request('https://bot.example.com/p/workers-ai/api/catalog'),
      params: {},
      authenticated: true,
    })
    expect(unsupRes.status).toBe(400)
    expect(((await unsupRes.json()) as { code: string }).code).toBe('unsupported')

    // 4) Success with query params
    const modelsMock = vi.fn(async () => [
      {
        id: 'm1',
        source: 1,
        name: '@cf/google/gemma-4-26b-a4b-it',
        description: 'Gemma 4 vision chat model',
        task: { id: 't1', name: 'Text Generation', description: '' },
        tags: ['vision'],
        properties: [{ property_id: 'function_calling', value: 'true' }],
      },
    ])
    const boundCtx = createMockContext(plugin, {
      ai: { run: vi.fn(), models: modelsMock } as unknown as Ai,
    })
    const okRes = await findRoute('GET', '/api/catalog').handler({
      ctx: boundCtx,
      request: new Request(
        'https://bot.example.com/p/workers-ai/api/catalog?category=chat&search=gemma&hideExperimental=true',
      ),
      params: {},
      authenticated: true,
    })
    expect(okRes.status).toBe(200)
    const body = (await okRes.json()) as { ok: boolean; total: number; models: Array<{ modelId: string }> }
    expect(body.ok).toBe(true)
    expect(body.total).toBe(1)
    expect(body.models[0]!.modelId).toBe('@cf/google/gemma-4-26b-a4b-it')
    expect(modelsMock).toHaveBeenCalledWith({
      per_page: 100,
      page: 1,
      hide_experimental: true,
      search: 'gemma',
    })
  })

  it('handles GET /api/state, PUT /api/config, and POST /api/config/reset', async () => {
    const ctx = createMockContext(plugin)

    const stateRes = await findRoute('GET', '/api/state').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/state'),
      params: {},
      authenticated: true,
    })
    expect(stateRes.status).toBe(200)
    const state = (await stateRes.json()) as {
      ok: boolean
      status: { bound: boolean; enabled: boolean }
      config: ReturnType<typeof createDefaultConfig>
      modelsByCategory: Record<string, unknown[]>
    }
    expect(state.ok).toBe(true)
    expect(state.status.bound).toBe(false)
    expect(state.status.enabled).toBe(true)
    expect(state.modelsByCategory['chat']!.length).toBeGreaterThan(0)

    const nextCfg = structuredClone(state.config)
    nextCfg.allowArbitraryModels = false
    nextCfg.defaultTimeoutMs = 12_000
    const putRes = await findRoute('PUT', '/api/config').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: nextCfg }),
      }),
      params: {},
      authenticated: true,
    })
    expect(putRes.status).toBe(200)
    const putData = (await putRes.json()) as { ok: boolean; status: { allowArbitraryModels: boolean; defaultTimeoutMs: number } }
    expect(putData.ok).toBe(true)
    expect(putData.status.allowArbitraryModels).toBe(false)
    expect(putData.status.defaultTimeoutMs).toBe(12_000)

    const badCfg = structuredClone(nextCfg)
    badCfg.defaultTimeoutMs = 100
    const badRes = await findRoute('PUT', '/api/config').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: badCfg }),
      }),
      params: {},
      authenticated: true,
    })
    expect(badRes.status).toBe(400)

    const resetRes = await findRoute('POST', '/api/config/reset').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/config/reset', { method: 'POST' }),
      params: {},
      authenticated: true,
    })
    expect(resetRes.status).toBe(200)
    const resetData = (await resetRes.json()) as { ok: boolean; status: { allowArbitraryModels: boolean } }
    expect(resetData.status.allowArbitraryModels).toBe(true)
  })

  it('handles test endpoints: chat, image, tts (Aura 2), embed', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00])
    const ai = {
      run: vi.fn(async (model: string) => {
        if (model.includes('flux')) return { image: uint8ArrayToBase64(pngBytes) }
        if (model.includes('aura')) {
          return new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(mp3Bytes)
              c.close()
            },
          })
        }
        if (model.includes('bge')) return { data: [[0.11, 0.22, 0.33, 0.44]] }
        return { response: 'Workers AI 正常运行！', usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 } }
      }),
    } as unknown as Ai

    const ctx = createMockContext(plugin, { ai })

    const chatRes = await findRoute('POST', '/api/test/chat').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/test/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'hi' }),
      }),
      params: {},
      authenticated: true,
    })
    expect(chatRes.status).toBe(200)
    expect(((await chatRes.json()) as { text: string }).text).toBe('Workers AI 正常运行！')

    const imgRes = await findRoute('POST', '/api/test/image').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/test/image', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'a cat' }),
      }),
      params: {},
      authenticated: true,
    })
    expect(imgRes.status).toBe(200)
    const imgData = (await imgRes.json()) as { ok: boolean; contentType: string; byteSize: number }
    expect(imgData.ok).toBe(true)
    expect(imgData.contentType).toBe('image/png')
    expect(imgData.byteSize).toBe(pngBytes.byteLength)

    const ttsRes = await findRoute('POST', '/api/test/tts').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/test/tts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Hello', speaker: 'luna' }),
      }),
      params: {},
      authenticated: true,
    })
    expect(ttsRes.status).toBe(200)
    const ttsData = (await ttsRes.json()) as { ok: boolean; contentType: string; model: string }
    expect(ttsData.ok).toBe(true)
    expect(ttsData.model).toBe('@cf/deepgram/aura-2-en')
    expect(ttsData.contentType).toBe('audio/mpeg')

    const embedRes = await findRoute('POST', '/api/test/embed').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/test/embed', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'hello' }),
      }),
      params: {},
      authenticated: true,
    })
    expect(embedRes.status).toBe(200)
    const embedData = (await embedRes.json()) as { ok: boolean; dimensions: number; count: number }
    expect(embedData.ok).toBe(true)
    expect(embedData.dimensions).toBe(4)
    expect(embedData.count).toBe(1)
  })

  it('runs /wai status and /wai test commands', async () => {
    const unbound = await runCommand(plugin, 'wai', '', { session: { isBotAdmin: true } })
    expect(String(unbound.replies[0])).toContain('未绑定')
    expect(String(unbound.replies[0])).toContain('llama-3.3-70b')

    const ai = {
      run: vi.fn(async () => ({ response: '连通测试通过' })),
    } as unknown as Ai
    const bound = await runCommand(plugin, 'wai', '', {
      session: { isBotAdmin: true },
      ctx: { ai },
    })
    expect(String(bound.replies[0])).toContain('已绑定')

    const testRun = await runCommand(plugin, 'wai', 'test 你好', {
      session: { isBotAdmin: true },
      ctx: { ai },
    })
    expect(String(testRun.replies[0])).toContain('测试成功')
    expect(String(testRun.replies[0])).toContain('连通测试通过')

    const testUnbound = await runCommand(plugin, 'wai', 'test 你好', {
      session: { isBotAdmin: true },
    })
    expect(String(testUnbound.replies[0])).toContain('测试失败')
  })
})

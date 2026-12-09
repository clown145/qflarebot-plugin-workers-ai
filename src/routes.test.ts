import { describe, expect, it, vi } from 'vitest'
import { createMockContext, runCommand } from '@qqbot/sdk/testing'
import { uint8ArrayToBase64 } from './binary.js'
import { createDefaultConfig, saveConfig, type StoredConfig } from './config.js'
import plugin from './index.js'
import { PAGE_HTML } from './page.js'
import { CATEGORY_META, ADAPTER_LABELS } from './presets.js'
import { createRoutes } from './routes.js'

function findRoute(method: string, path: string) {
  const routes = createRoutes()
  const route = routes.find((r) => r.method === method && r.path === path)
  if (!route) throw new Error(`Route not found: ${method} ${path}`)
  return route
}

function buildSeededTestConfig(): StoredConfig {
  const cfg = createDefaultConfig()
  cfg.models = [
    {
      alias: 'llama-3.3-70b',
      modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      category: 'chat',
      adapter: 'chat',
      label: 'Llama 3.3 70B FP8 Fast',
      capabilities: ['text', 'tools', 'json'],
      defaultParams: { max_tokens: 1024 },
      enabled: true,
      isPreset: false,
    },
    {
      alias: 'flux-schnell',
      modelId: '@cf/black-forest-labs/flux-1-schnell',
      category: 'image',
      adapter: 'image-flux',
      label: 'FLUX.1 [schnell]',
      capabilities: ['image'],
      defaultParams: { steps: 4 },
      enabled: true,
      isPreset: false,
    },
    {
      alias: 'aura-2-en',
      modelId: '@cf/deepgram/aura-2-en',
      category: 'tts',
      adapter: 'tts-aura',
      label: 'Deepgram Aura 2 (EN)',
      capabilities: ['tts'],
      defaultParams: { speaker: 'luna', encoding: 'mp3' },
      enabled: true,
      isPreset: false,
    },
    {
      alias: 'bge-m3',
      modelId: '@cf/baai/bge-m3',
      category: 'embedding',
      adapter: 'embedding',
      label: 'BGE-M3',
      capabilities: ['embedding'],
      enabled: true,
      isPreset: false,
    },
  ]
  cfg.defaults = {
    chat: 'llama-3.3-70b',
    image: 'flux-schnell',
    'image-edit': '',
    stt: '',
    tts: 'aura-2-en',
    embedding: 'bge-m3',
  }
  return cfg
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

  it('PAGE_HTML follows QFlareBot UI safety rules, uses <dialog>, strict MIME/base64 checks, and unified auto-fetching live catalog UI', () => {
    expect(PAGE_HTML).toContain('href="/tokens.css"')
    expect(PAGE_HTML).toContain("from '/bridge.js'")
    expect(PAGE_HTML).toContain("bridge.setTitle('Workers AI')")
    expect(PAGE_HTML).toContain('bridge.setDirty?.(')
    // 禁止任何 innerHTML / insertAdjacentHTML / document.write 拼接与内联事件属性
    expect(PAGE_HTML).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/i)
    expect(PAGE_HTML).not.toMatch(/\son(?:click|change|input|submit|load|error)\s*=/i)
    // 禁止调用 sandbox 禁用的 window.confirm / alert / prompt，使用页内 <dialog>
    expect(PAGE_HTML).not.toMatch(/\b(?:window\.)?(?:confirm|alert|prompt)\s*\(/)
    expect(PAGE_HTML).toContain('<dialog id="confirmDialog"')
    // 严格图片/音频 MIME 白名单（禁止 svg）与 Base64 正则校验
    expect(PAGE_HTML).toContain('ALLOWED_IMAGE_MIMES')
    expect(PAGE_HTML).toContain('ALLOWED_AUDIO_MIMES')
    expect(PAGE_HTML).toContain('BASE64_PATTERN')
    expect(PAGE_HTML).not.toContain('image/svg+xml')
    // 统一实时官方模型目录 UI：自动拉取 /api/catalog?includeDeprecated=true、筛选控件、弃用与自定义标签、并发乱序保护
    expect(PAGE_HTML).toContain('id="fetchCatalogBtn"')
    expect(PAGE_HTML).toContain('/api/catalog?includeDeprecated=true')
    expect(PAGE_HTML).toContain('catalogRequestSeq')
    expect(PAGE_HTML).toContain('id="scopeAllBtn"')
    expect(PAGE_HTML).toContain('id="scopeEnabledBtn"')
    expect(PAGE_HTML).toContain('id="catalogSearch"')
    expect(PAGE_HTML).toContain('id="catalogHideExp"')
    expect(PAGE_HTML).toContain('id="catalogShowDep"')
    expect(PAGE_HTML).toContain('id="edCapabilities"')
    expect(PAGE_HTML).toContain('官方已弃用')
    expect(PAGE_HTML).toContain('自定义 / 未在官方目录中')
    expect(PAGE_HTML).toContain('lastAutoTtsValue')
    expect(PAGE_HTML).toContain('TTS_FAMILY_SPECS')
    expect(PAGE_HTML).toContain('collectKnownTtsDefaults')
    expect(PAGE_HTML).toContain("addEventListener('close'")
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

    // 所有脚本引用的 DOM ID 在 HTML 中必须存在，且无未使用的 scopeToggleBar
    expect(PAGE_HTML).not.toContain('scopeToggleBar')
    expect(PAGE_HTML).toContain('submittedSnapshot')
    const htmlPart = PAGE_HTML.slice(0, PAGE_HTML.indexOf('<script type="module">'))
    const definedIds = new Set(Array.from(htmlPart.matchAll(/\bid="([^"]+)"/g), (m) => m[1]!))
    const literalIds = Array.from(scriptBody.matchAll(/\$\(\s*'([^']+)'\s*\)/g), (m) => m[1]!)
    const dynamicIds = [
      'tab-overview',
      'tab-models',
      'tab-settings',
      'test-chat',
      'test-image',
      'test-tts',
      'test-embed',
    ]
    const missingIds = [...new Set([...literalIds, ...dynamicIds])].filter((id) => !definedIds.has(id))
    expect(missingIds).toEqual([])
  })

  it('PAGE_HTML runtime handles failed initial state, in-flight save edits, loadState editor close, CTA search clear, image-edit cap sync, and unmapped dedupe', async () => {
    const match = /<script type="module">([\s\S]*?)<\/script>/.exec(PAGE_HTML)
    expect(match).not.toBeNull()
    const scriptBody = match![1]!.replace(/^\s*import\s+\{\s*createBridge\s*\}\s+from\s+'\/bridge\.js'\s*$/m, '')
    const htmlPart = PAGE_HTML.slice(0, PAGE_HTML.indexOf('<script type="module">'))

    class FakeElement {
      tag: string
      attrs = new Map<string, string>()
      classes = new Set<string>()
      dataset: Record<string, string> = {}
      children: Array<FakeElement | { textContent: string }> = []
      listeners = new Map<string, Array<(ev: unknown) => void>>()
      textContent = ''
      value = ''
      checked = false
      disabled = false
      placeholder = ''
      alt = ''
      src = ''
      controls = false
      open = false

      constructor(tag: string) {
        this.tag = tag.toLowerCase()
      }

      get className(): string {
        return Array.from(this.classes).join(' ')
      }

      set className(val: string) {
        this.classes = new Set(String(val || '').split(/\s+/).filter(Boolean))
      }

      classList = {
        add: (...names: string[]) => {
          for (const n of names) if (n) this.classes.add(n)
        },
        remove: (...names: string[]) => {
          for (const n of names) this.classes.delete(n)
        },
        toggle: (name: string, force?: boolean) => {
          if (force === undefined) {
            if (this.classes.has(name)) this.classes.delete(name)
            else this.classes.add(name)
            return this.classes.has(name)
          }
          if (force) this.classes.add(name)
          else this.classes.delete(name)
          return force
        },
        contains: (name: string) => this.classes.has(name),
      }

      setAttribute(k: string, v: string) {
        this.attrs.set(k, String(v))
        if (k === 'class') this.className = v
        if (k === 'value') this.value = String(v)
        if (k === 'open') this.open = true
      }

      removeAttribute(k: string) {
        this.attrs.delete(k)
        if (k === 'open') this.open = false
      }

      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? []
        list.push(fn)
        this.listeners.set(type, list)
      }

      dispatch(type: string, ev: Record<string, unknown> = {}) {
        const event = { target: this, preventDefault: () => {}, ...ev }
        for (const fn of this.listeners.get(type) ?? []) {
          fn(event)
        }
      }

      appendChild(node: FakeElement | { textContent: string }) {
        this.children.push(node)
        return node
      }

      replaceChildren(...nodes: Array<FakeElement | { textContent: string }>) {
        this.children = [...nodes]
      }

      showModal() {
        this.open = true
      }

      close() {
        this.open = false
        this.dispatch('close')
      }

      querySelectorAll(selector: string): FakeElement[] {
        const out: FakeElement[] = []
        const walk = (node: FakeElement) => {
          for (const child of node.children) {
            if (!(child instanceof FakeElement)) continue
            if (
              selector === 'input[type="checkbox"]' &&
              child.tag === 'input' &&
              child.attrs.get('type') === 'checkbox'
            ) {
              out.push(child)
            } else if (selector === 'button' && child.tag === 'button') {
              out.push(child)
            }
            walk(child)
          }
        }
        walk(this)
        return out
      }

      collectText(): string {
        const parts: string[] = []
        if (this.textContent) parts.push(this.textContent)
        for (const child of this.children) {
          if (child instanceof FakeElement) parts.push(child.collectText())
          else if (child.textContent) parts.push(child.textContent)
        }
        return parts.join(' ')
      }
    }

    function bootPage(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
      const elements = new Map<string, FakeElement>()
      for (const m of htmlPart.matchAll(/<([a-zA-Z0-9-]+)\b([^>]*)\bid="([^"]+)"([^>]*)>/g)) {
        const tag = m[1]!
        const attrsStr = `${m[2] ?? ''} ${m[4] ?? ''}`
        const id = m[3]!
        const node = new FakeElement(tag)
        const clsMatch = /\bclass="([^"]*)"/.exec(attrsStr)
        if (clsMatch) node.className = clsMatch[1]!
        const valMatch = /\bvalue="([^"]*)"/.exec(attrsStr)
        if (valMatch) node.value = valMatch[1]!
        if (/\bdisabled\b/.test(attrsStr)) node.disabled = true
        elements.set(id, node)
      }

      const tabBtns = ['overview', 'models', 'settings'].map((tab) => {
        const btn = new FakeElement('button')
        btn.className = tab === 'overview' ? 'tab-btn active' : 'tab-btn'
        btn.dataset.tab = tab
        return btn
      })
      const testChips = ['chat', 'image', 'tts', 'embed'].map((t) => {
        const btn = new FakeElement('button')
        btn.className = t === 'chat' ? 'chip active' : 'chip'
        btn.dataset.test = t
        return btn
      })

      const mockDocument = {
        getElementById: (id: string) => elements.get(id) ?? null,
        createElement: (tag: string) => new FakeElement(tag),
        createTextNode: (text: string) => ({ textContent: String(text) }),
        querySelectorAll: (selector: string) => {
          if (selector === '.tab-btn') return tabBtns
          if (selector === '#testSubtabs .chip') return testChips
          return []
        },
      }

      const toasts: Array<{ msg: string; level?: string }> = []
      const dirtyCalls: boolean[] = []
      const bridgeMock = {
        setTitle: vi.fn(),
        setDirty: vi.fn((d: boolean) => dirtyCalls.push(Boolean(d))),
        toast: vi.fn((msg: string, level?: string) => toasts.push({ msg, level })),
        fetch: vi.fn((url: string, init?: RequestInit) => fetchImpl(url, init)),
      }

      const runner = new Function('document', 'navigator', 'createBridge', scriptBody)
      runner(
        mockDocument,
        { clipboard: { writeText: vi.fn(async () => {}) } },
        async () => bridgeMock,
      )

      const flush = async () => {
        for (let i = 0; i < 4; i += 1) {
          await new Promise((r) => setTimeout(r, 0))
        }
      }

      return { elements, tabBtns, toasts, dirtyCalls, bridgeMock, flush }
    }

    function makeStatePayload(config: StoredConfig) {
      const enabledModels = config.models.filter((m) => m.enabled)
      const modelsByCategory = {
        chat: enabledModels.filter((m) => m.category === 'chat').map((m) => ({ ...m, isDefault: config.defaults.chat === m.alias })),
        image: enabledModels.filter((m) => m.category === 'image').map((m) => ({ ...m, isDefault: config.defaults.image === m.alias })),
        'image-edit': enabledModels.filter((m) => m.category === 'image-edit').map((m) => ({ ...m, isDefault: config.defaults['image-edit'] === m.alias })),
        stt: enabledModels.filter((m) => m.category === 'stt').map((m) => ({ ...m, isDefault: config.defaults.stt === m.alias })),
        tts: enabledModels.filter((m) => m.category === 'tts').map((m) => ({ ...m, isDefault: config.defaults.tts === m.alias })),
        embedding: enabledModels.filter((m) => m.category === 'embedding').map((m) => ({ ...m, isDefault: config.defaults.embedding === m.alias })),
      }
      return {
        ok: true,
        status: {
          bound: true,
          enabled: config.enabled,
          allowArbitraryModels: config.allowArbitraryModels,
          defaultTimeoutMs: config.defaultTimeoutMs,
          defaults: config.defaults,
          enabledCount: {
            chat: modelsByCategory.chat.length,
            image: modelsByCategory.image.length,
            'image-edit': modelsByCategory['image-edit'].length,
            stt: modelsByCategory.stt.length,
            tts: modelsByCategory.tts.length,
            embedding: modelsByCategory.embedding.length,
          },
          totalEnabled: enabledModels.length,
        },
        config,
        stored: true,
        corrupt: false,
        categories: CATEGORY_META,
        adapters: ADAPTER_LABELS,
        limits: { maxModels: 64 },
        modelsByCategory,
      }
    }

    // 1) Initial GET /api/state failure: all controls guarded against null draft / serverState,
    //    and recovering via refreshBtn automatically pulls /api/catalog with valid embedding adapter.
    {
      const resetCalls: string[] = []
      const catalogCalls: string[] = []
      let stateHealthy = false
      const recoveredCfg = createDefaultConfig()
      const env = bootPage(async (url) => {
        if (url === '/api/config/reset') resetCalls.push(url)
        if (url.startsWith('/api/catalog')) {
          catalogCalls.push(url)
          return new Response(
            JSON.stringify({
              ok: true,
              total: 1,
              models: [
                {
                  id: 'e1',
                  modelId: '@cf/baai/bge-m3',
                  name: 'bge-m3',
                  description: 'Multilingual embedding',
                  task: 'Text Embeddings',
                  category: 'embedding',
                  recommendedAdapter: 'embedding',
                  suggestedAlias: 'bge-m3',
                  capabilities: ['embedding'],
                  tags: [],
                  properties: {},
                  beta: false,
                  deprecated: false,
                  configured: false,
                },
              ],
            }),
            { status: 200 },
          )
        }
        if (url === '/api/state' && stateHealthy) {
          return new Response(JSON.stringify(makeStatePayload(structuredClone(recoveredCfg))), { status: 200 })
        }
        return new Response(JSON.stringify({ ok: false, error: 'backend unavailable' }), { status: 500 })
      })
      await env.flush()

      expect(() => {
        env.elements.get('catalogSearch')!.value = 'llama'
        env.elements.get('catalogSearch')!.dispatch('input')
        env.elements.get('fetchCatalogBtn')!.dispatch('click')
        env.elements.get('cfgEnabled')!.checked = false
        env.elements.get('cfgEnabled')!.dispatch('change')
        env.elements.get('cfgAllowArbitrary')!.checked = false
        env.elements.get('cfgAllowArbitrary')!.dispatch('change')
        env.elements.get('cfgTimeout')!.value = '15000'
        env.elements.get('cfgTimeout')!.dispatch('input')
        env.elements.get('addCustomBtn')!.dispatch('click')
        env.elements.get('applyEditorBtn')!.dispatch('click')
        env.elements.get('saveBtn')!.dispatch('click')
        env.elements.get('resetBtn')!.dispatch('click')
      }).not.toThrow()
      await env.flush()

      expect(resetCalls).toEqual([])
      expect(catalogCalls).toEqual([])
      expect(env.elements.get('modelEditor')!.classList.contains('hidden')).toBe(true)
      expect(env.toasts.some((t) => t.msg.includes('状态尚未加载'))).toBe(true)
      // Failed initial load shows actionable error banners in both Overview and Catalog and keeps test buttons disabled
      expect(env.elements.get('globalAlert')!.classList.contains('hidden')).toBe(false)
      expect(env.elements.get('globalAlert')!.collectText()).toContain('backend unavailable')
      expect(env.elements.get('catalogStatus')!.collectText()).toContain('尚未加载插件状态')
      for (const btnId of ['runChatBtn', 'runImageBtn', 'runTtsBtn', 'runEmbedBtn']) {
        expect(env.elements.get(btnId)!.disabled).toBe(true)
      }

      // Clicking inline retry button in #catalogStatus recovers state and auto-loads official catalog with embedding adapter
      stateHealthy = true
      env.elements.get('catalogSearch')!.value = ''
      const retryCatalogStateBtn = env.elements.get('catalogStatus')!.querySelectorAll('button')[0]!
      expect(retryCatalogStateBtn).toBeDefined()
      retryCatalogStateBtn.dispatch('click')
      await env.flush()
      expect(catalogCalls.length).toBe(1)
      expect(env.elements.get('globalAlert')!.classList.contains('hidden')).toBe(true)
      const recoveredText = env.elements.get('modelList')!.collectText()
      expect(recoveredText).toContain('@cf/baai/bge-m3')
      expect(recoveredText).toContain('适配器: embedding')
    }

    // 2) Full interactive flow: loadState closes editor, saveDraft protects in-flight edits & disables discardBtn,
    //    CTA clears catalogSearch, edModelId syncs image-edit capabilities, and unmapped models are deduped.
    {
      const initialCfg = createDefaultConfig()
      initialCfg.version = 1
      initialCfg.models = [
        {
          alias: 'm2m100',
          modelId: '@cf/meta/m2m100-1.2b',
          category: 'chat',
          adapter: 'chat',
          label: 'M2M100 Custom',
          capabilities: ['text'],
          enabled: true,
          isPreset: false,
        },
      ]
      initialCfg.defaults.chat = 'm2m100'

      let currentServerCfg = structuredClone(initialCfg)
      let pendingPutResolve: ((res: Response) => void) | null = null
      let holdNextState = false
      let pendingStateResolve: ((res: Response) => void) | null = null
      const putPayloads: StoredConfig[] = []

      const catalogItems = [
        {
          id: 'c1',
          modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
          name: 'llama-3.3-70b-instruct-fp8-fast',
          description: 'Llama 3.3',
          task: 'Text Generation',
          category: 'chat',
          recommendedAdapter: 'chat',
          suggestedAlias: 'llama-3.3-70b-instruct-fp8-fast',
          capabilities: ['text'],
          tags: [],
          properties: {},
          beta: false,
          deprecated: false,
          configured: false,
        },
        {
          id: 'u1',
          modelId: '@cf/meta/m2m100-1.2b',
          name: 'm2m100-1.2b',
          description: 'Translation model',
          task: 'Translation',
          suggestedAlias: 'm2m100-1.2b',
          capabilities: [],
          tags: [],
          properties: {},
          beta: false,
          deprecated: false,
          configured: true,
        },
        {
          id: 'u2',
          modelId: '@cf/deepgram/flux',
          name: 'flux',
          description: 'Realtime WebSocket ASR',
          task: 'Automatic Speech Recognition',
          suggestedAlias: 'flux',
          capabilities: [],
          tags: ['websocket-only'],
          properties: { websocket_only: 'true' },
          beta: false,
          deprecated: false,
          configured: false,
        },
      ]

      const env = bootPage(async (url, init) => {
        if (url === '/api/state') {
          if (holdNextState) {
            holdNextState = false
            return new Promise<Response>((resolve) => {
              pendingStateResolve = resolve
            })
          }
          return new Response(JSON.stringify(makeStatePayload(structuredClone(currentServerCfg))), { status: 200 })
        }
        if (url.startsWith('/api/catalog')) {
          return new Response(JSON.stringify({ ok: true, total: catalogItems.length, models: catalogItems }), {
            status: 200,
          })
        }
        if (url === '/api/config' && init?.method === 'PUT') {
          const parsed = JSON.parse(String(init.body)) as { config: StoredConfig }
          putPayloads.push(structuredClone(parsed.config))
          return new Promise<Response>((resolve) => {
            pendingPutResolve = resolve
          })
        }
        return new Response(JSON.stringify({ ok: false, error: 'unexpected route ' + url }), { status: 404 })
      })
      await env.flush()

      // (a) Unmapped official model already enabled in draft.models is NOT duplicated in Section 3,
      //     AND still searchable via rawMeta.task / rawMeta.description in Section 1
      const searchEl = env.elements.get('catalogSearch')!
      searchEl.value = 'm2m100'
      searchEl.dispatch('input')
      const listEl = env.elements.get('modelList')!
      const m2mRows = listEl.children.filter((c) => c instanceof FakeElement) as FakeElement[]
      expect(m2mRows.filter((r) => r.collectText().includes('@cf/meta/m2m100-1.2b'))).toHaveLength(1)
      expect(m2mRows.some((r) => r.classList.contains('section-divider'))).toBe(false)

      searchEl.value = 'Translation'
      searchEl.dispatch('input')
      const transRows = listEl.children.filter((c) => c instanceof FakeElement) as FakeElement[]
      expect(transRows.filter((r) => r.collectText().includes('@cf/meta/m2m100-1.2b'))).toHaveLength(1)
      expect(transRows.some((r) => r.classList.contains('section-divider'))).toBe(false)

      // Switching to 「仅看已启用」 still matches via rawMeta.task / rawMeta.description
      env.elements.get('scopeEnabledBtn')!.dispatch('click')
      const enabledTransRows = listEl.children.filter((c) => c instanceof FakeElement) as FakeElement[]
      expect(enabledTransRows.filter((r) => r.collectText().includes('@cf/meta/m2m100-1.2b'))).toHaveLength(1)
      env.elements.get('scopeAllBtn')!.dispatch('click')

      // Non-enabled unmapped model (@cf/deepgram/flux) still appears in Section 3 when searched
      searchEl.value = 'flux'
      searchEl.dispatch('input')
      const fluxRows = listEl.children.filter((c) => c instanceof FakeElement) as FakeElement[]
      expect(fluxRows.some((r) => r.classList.contains('section-divider'))).toBe(true)
      expect(fluxRows.some((r) => r.collectText().includes('@cf/deepgram/flux'))).toBe(true)

      // (b) Normal tab click preserves search, while empty-state CTA clears #catalogSearch
      searchEl.value = 'stale-search'
      env.tabBtns[1]!.dispatch('click')
      expect(searchEl.value).toBe('stale-search')
      const imageEmptyCta = env.elements.get('imageEmptyHint')!.querySelectorAll('button')[0]!
      expect(imageEmptyCta).toBeDefined()
      imageEmptyCta.dispatch('click')
      expect(searchEl.value).toBe('')

      // (c) loadState() closes #modelEditor when replacing draft (dirty === false)
      env.elements.get('addCustomBtn')!.dispatch('click')
      expect(env.elements.get('modelEditor')!.classList.contains('hidden')).toBe(false)
      env.elements.get('refreshBtn')!.dispatch('click')
      await env.flush()
      expect(env.elements.get('modelEditor')!.classList.contains('hidden')).toBe(true)

      // (d) #edModelId input in image-edit add mode auto-infers edit-inpainting AND checks inpainting capability
      env.elements.get('addCustomBtn')!.dispatch('click')
      const edCategory = env.elements.get('edCategory')!
      const edAdapter = env.elements.get('edAdapter')!
      const edModelId = env.elements.get('edModelId')!
      const edCaps = env.elements.get('edCapabilities')!
      edCategory.value = 'image-edit'
      edCategory.dispatch('change')
      expect(edAdapter.value).toBe('edit-img2img')
      expect(edCaps.querySelectorAll('input[type="checkbox"]').find((b) => b.value === 'inpainting')?.checked).toBe(
        false,
      )
      edModelId.value = '@cf/custom/sd-inpainting-v1'
      edModelId.dispatch('input')
      expect(edAdapter.value).toBe('edit-inpainting')
      expect(edCaps.querySelectorAll('input[type="checkbox"]').find((b) => b.value === 'inpainting')?.checked).toBe(
        true,
      )
      edModelId.value = '@cf/black-forest-labs/flux-2-dev'
      edModelId.dispatch('input')
      expect(edAdapter.value).toBe('edit-flux2')
      expect(edCaps.querySelectorAll('input[type="checkbox"]').find((b) => b.value === 'inpainting')?.checked).toBe(
        false,
      )

      // (e) saveDraft() disables discardBtn while in-flight, and preserves newer in-flight edits!
      const cfgEnabled = env.elements.get('cfgEnabled')!
      const cfgAllowArbitrary = env.elements.get('cfgAllowArbitrary')!
      const saveBtn = env.elements.get('saveBtn')!
      const discardBtn = env.elements.get('discardBtn')!
      const saveBar = env.elements.get('saveBar')!

      cfgEnabled.checked = false
      cfgEnabled.dispatch('change')
      expect(saveBar.classList.contains('hidden')).toBe(false)

      // Start PUT /api/config (editor still open in add mode): disables save/discard/reset/refresh
      saveBtn.dispatch('click')
      expect(saveBtn.disabled).toBe(true)
      expect(discardBtn.disabled).toBe(true)
      expect(env.elements.get('resetBtn')!.disabled).toBe(true)
      expect(env.elements.get('refreshBtn')!.disabled).toBe(true)

      // User makes a NEW edit while PUT /api/config is still in flight
      cfgAllowArbitrary.checked = false
      cfgAllowArbitrary.dispatch('change')

      // Resolve in-flight PUT with server response (version 2, allowArbitraryModels still true)
      const savedV2 = structuredClone(putPayloads[0]!)
      savedV2.version = 2
      currentServerCfg = structuredClone(savedV2)
      pendingPutResolve!(new Response(JSON.stringify(makeStatePayload(savedV2)), { status: 200 }))
      pendingPutResolve = null
      await env.flush()

      expect(saveBtn.disabled).toBe(false)
      expect(discardBtn.disabled).toBe(false)
      // Newer edit preserved, saveBar stays visible, editor stays open, and warning toast shown
      expect(cfgAllowArbitrary.checked).toBe(false)
      expect(saveBar.classList.contains('hidden')).toBe(false)
      expect(env.elements.get('modelEditor')!.classList.contains('hidden')).toBe(false)
      expect(env.toasts.some((t) => t.msg.includes('保存期间有新修改尚未保存'))).toBe(true)

      // Clean second save (no edits during flight): sends updated version 2 + allowArbitraryModels: false,
      // then closes editor and clears dirty state
      saveBtn.dispatch('click')
      expect(putPayloads[1]!.version).toBe(2)
      expect(putPayloads[1]!.allowArbitraryModels).toBe(false)
      const savedV3 = structuredClone(putPayloads[1]!)
      savedV3.version = 3
      currentServerCfg = structuredClone(savedV3)
      pendingPutResolve!(new Response(JSON.stringify(makeStatePayload(savedV3)), { status: 200 }))
      pendingPutResolve = null
      await env.flush()

      expect(saveBar.classList.contains('hidden')).toBe(true)
      expect(env.elements.get('modelEditor')!.classList.contains('hidden')).toBe(true)
      expect(env.toasts.some((t) => t.msg === '配置已保存')).toBe(true)

      // (f) loadState(true) while dirty === true syncs draft.version so reverting edits clears dirty cleanly
      cfgEnabled.checked = true
      cfgEnabled.dispatch('change')
      expect(saveBar.classList.contains('hidden')).toBe(false)
      currentServerCfg.version = 4
      env.elements.get('refreshBtn')!.dispatch('click')
      await env.flush()
      expect(saveBar.classList.contains('hidden')).toBe(false)
      // Revert back to server state (enabled = false); with draft.version synced to 4, saveBar hides
      cfgEnabled.checked = false
      cfgEnabled.dispatch('change')
      expect(saveBar.classList.contains('hidden')).toBe(true)

      // (g) Stale slow GET /api/state resolving AFTER PUT /api/config is discarded by stateSyncSeq (no rollback!)
      const staleV4 = structuredClone(currentServerCfg)
      cfgEnabled.checked = true
      cfgEnabled.dispatch('change')
      holdNextState = true
      env.elements.get('refreshBtn')!.dispatch('click')
      expect(pendingStateResolve).not.toBeNull()
      // Save while stale GET /api/state is still in flight
      saveBtn.dispatch('click')
      const savedV5 = structuredClone(putPayloads[2]!)
      savedV5.version = 5
      currentServerCfg = structuredClone(savedV5)
      pendingPutResolve!(new Response(JSON.stringify(makeStatePayload(savedV5)), { status: 200 }))
      pendingPutResolve = null
      await env.flush()
      expect(cfgEnabled.checked).toBe(true)
      expect(saveBar.classList.contains('hidden')).toBe(true)

      // Now the earlier stale GET /api/state (v4, enabled: false) arrives late — must be ignored!
      pendingStateResolve!(new Response(JSON.stringify(makeStatePayload(staleV4)), { status: 200 }))
      pendingStateResolve = null
      await env.flush()
      expect(cfgEnabled.checked).toBe(true)
      expect(saveBar.classList.contains('hidden')).toBe(true)
    }
  })

  it('PAGE_HTML syncTtsInputsForSelectedModel resets incompatible/default speakers, updates dynamic placeholder, and preserves compatible custom speakers', () => {
    const match = /<script type="module">([\s\S]*?)<\/script>/.exec(PAGE_HTML)
    expect(match).not.toBeNull()
    const scriptBody = match![1]!
    const fnMatch =
      /(const TTS_FAMILY_SPECS = \{[\s\S]*?function syncTtsInputsForSelectedModel\(\)[\s\S]*?\n    \})/.exec(
        scriptBody,
      )
    expect(fnMatch).not.toBeNull()

    const ttsSelect = { value: 'aura-2-en' }
    const ttsInput = { value: 'luna', placeholder: '' }
    const serverState = {
      modelsByCategory: {
        tts: [
          { alias: 'aura-2-en', modelId: '@cf/deepgram/aura-2-en', adapter: 'tts-aura', defaultParams: { speaker: 'luna' } },
          { alias: 'aura-2-es', modelId: '@cf/deepgram/aura-2-es', adapter: 'tts-aura', defaultParams: { speaker: 'celeste' } },
          { alias: 'aura-1', modelId: '@cf/deepgram/aura-1', adapter: 'tts-aura', defaultParams: { speaker: 'luna' } },
          { alias: 'melotts', modelId: '@cf/myshell-ai/melotts', adapter: 'tts-melotts', defaultParams: { lang: 'zh' } },
        ],
      },
    }
    const runner = new Function(
      '$',
      'serverState',
      `let lastAutoTtsValue = '';\nconst autoFilledTtsValues = new Set();\n${fnMatch![1]!}\nreturn { syncTtsInputsForSelectedModel };`,
    )
    const { syncTtsInputsForSelectedModel } = runner(
      (id: string) => (id === 'ttsModel' ? ttsSelect : ttsInput),
      serverState,
    ) as { syncTtsInputsForSelectedModel: () => void }

    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('luna')
    expect(ttsInput.placeholder).toBe('如 luna / thalia / apollo')

    ttsSelect.value = 'aura-2-es'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('celeste')
    expect(ttsInput.placeholder).toBe('如 celeste / sirio / diana')

    ttsSelect.value = 'aura-1'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('luna')
    expect(ttsInput.placeholder).toBe('如 luna / asteria / orion')

    ttsSelect.value = 'melotts'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('zh')
    expect(ttsInput.placeholder).toBe('如 zh / en')

    // Incompatible custom speaker resets across family switches (e.g. thalia -> aura-2-es / melotts / aura-1)
    ttsSelect.value = 'aura-2-en'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('luna')
    ttsInput.value = 'thalia'
    ttsSelect.value = 'aura-2-es'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('celeste')
    expect(ttsInput.placeholder).toBe('如 celeste / sirio / diana')

    ttsSelect.value = 'aura-2-en'
    syncTtsInputsForSelectedModel()
    ttsInput.value = 'thalia'
    ttsSelect.value = 'melotts'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('zh')

    ttsSelect.value = 'aura-2-en'
    syncTtsInputsForSelectedModel()
    ttsInput.value = 'thalia'
    ttsSelect.value = 'aura-1'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('luna')

    // Compatible custom speaker (orion is valid on both aura-2-en and aura-1) is preserved, then reset for aura-2-es
    ttsSelect.value = 'aura-2-en'
    syncTtsInputsForSelectedModel()
    ttsInput.value = 'orion'
    ttsSelect.value = 'aura-1'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('orion')
    ttsSelect.value = 'aura-2-es'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('celeste')

    // MeloTTS custom language resets when switching back to Aura, and empty input resets to default
    ttsSelect.value = 'melotts'
    syncTtsInputsForSelectedModel()
    ttsInput.value = 'jp'
    ttsSelect.value = 'aura-2-en'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('luna')

    ttsInput.value = ''
    ttsSelect.value = 'aura-2-es'
    syncTtsInputsForSelectedModel()
    expect(ttsInput.value).toBe('celeste')
  })

  it('PAGE_HTML catalog helpers expand multi-capability flux-2 slots, avoid alias collisions, and auto-promote category defaults on toggle', () => {
    const match = /<script type="module">([\s\S]*?)<\/script>/.exec(PAGE_HTML)
    expect(match).not.toBeNull()
    const scriptBody = match![1]!
    const blockMatch =
      /(function deriveBaseAlias\(modelId\)[\s\S]*?function disableDraftModel\(draftIdx\)[\s\S]*?\n    \})/.exec(
        scriptBody,
      )
    expect(blockMatch).not.toBeNull()

    const defaultCapMatch = /(function defaultCapabilitiesFor\([\s\S]*?\n    \})/.exec(scriptBody)
    const defaultParamsMatch = /(function inferClientDefaultParams\([\s\S]*?\n    \})/.exec(scriptBody)
    expect(defaultCapMatch).not.toBeNull()
    expect(defaultParamsMatch).not.toBeNull()

    const draft = createDefaultConfig()
    const serverState = {
      limits: { maxModels: 64 },
      categories: {
        chat: { shortLabel: '对话', adapters: ['chat'], defaultAdapter: 'chat' },
        image: { shortLabel: '生图', adapters: ['image-flux', 'image-flux2', 'image-sdxl'], defaultAdapter: 'image-flux' },
        'image-edit': { shortLabel: '改图', adapters: ['edit-flux2', 'edit-img2img', 'edit-inpainting', 'edit-b64'], defaultAdapter: 'edit-flux2' },
        stt: { shortLabel: '识别', adapters: ['stt-whisper-b64', 'stt-whisper-bytes', 'stt-deepgram'], defaultAdapter: 'stt-whisper-b64' },
        tts: { shortLabel: '合成', adapters: ['tts-aura', 'tts-melotts'], defaultAdapter: 'tts-aura' },
        embedding: { shortLabel: '向量', adapters: ['embedding'], defaultAdapter: 'embedding' },
      },
    }

    const runner = new Function(
      'draft',
      'serverState',
      'bridge',
      `const CAT_ORDER = ['chat', 'image', 'image-edit', 'stt', 'tts', 'embedding'];
      const catLabel = (c) => serverState.categories[c]?.shortLabel || c;
      let editingIndex = -1;
      let catalogRawItems = [], catalogSlots = [], catalogUnmapped = [];
      let catalogSlotMap = new Map(), catalogMetaByModelId = new Map();
      const closeEditor = () => { editingIndex = -1; };
      const recomputeDirty = () => {};
      const renderCatalogArea = () => {};
      ${defaultCapMatch![1]!}
      ${defaultParamsMatch![1]!}
      ${blockMatch![1]!}
      return {
        rebuildCatalogIndex,
        getSlots: () => catalogSlots,
        getUnmapped: () => catalogUnmapped,
        makeUniqueAlias,
        enableCatalogSlot,
        disableDraftModel,
      };`,
    )

    const api = runner(draft, serverState, { toast: vi.fn() }) as {
      rebuildCatalogIndex: (items: unknown[]) => void
      getSlots: () => Array<{
        key: string
        category: string
        modelId: string
        adapter: string
        suggestedAlias: string
        capabilities: string[]
        deprecated: boolean
      }>
      getUnmapped: () => Array<{ modelId: string }>
      makeUniqueAlias: (preferred: string) => string
      enableCatalogSlot: (slot: unknown) => void
      disableDraftModel: (idx: number) => void
    }

    api.rebuildCatalogIndex([
      {
        modelId: '@cf/black-forest-labs/flux-2-klein-9b',
        name: 'flux-2-klein-9b',
        category: 'image',
        extraCategories: ['image-edit'],
        recommendedAdapter: 'image-flux2',
        suggestedAlias: 'flux-2-klein-9b',
        capabilities: ['image', 'image-edit'],
        tags: [],
        beta: false,
        deprecated: false,
      },
      {
        modelId: '@cf/black-forest-labs/flux-1-schnell',
        name: 'flux-1-schnell',
        category: 'image',
        recommendedAdapter: 'image-flux',
        suggestedAlias: 'flux-1-schnell',
        capabilities: ['image'],
        tags: [],
        beta: false,
        deprecated: false,
      },
      {
        modelId: '@cf/deepgram/flux',
        name: 'flux',
        tags: ['websocket-only'],
        properties: { websocket_only: 'true' },
        beta: false,
        deprecated: false,
      },
    ])

    const slots = api.getSlots()
    expect(slots.map((s) => s.key)).toEqual([
      'image:@cf/black-forest-labs/flux-1-schnell',
      'image:@cf/black-forest-labs/flux-2-klein-9b',
      'image-edit:@cf/black-forest-labs/flux-2-klein-9b',
    ])
    const editSlot = slots.find((s) => s.category === 'image-edit')!
    expect(editSlot.adapter).toBe('edit-flux2')
    expect(editSlot.suggestedAlias).toBe('flux-2-klein-9b-edit')
    expect(editSlot.capabilities).toEqual(['image-edit'])
    expect(api.getUnmapped().map((u) => u.modelId)).toEqual(['@cf/deepgram/flux'])

    // Toggle ON first image model -> becomes category default
    api.enableCatalogSlot(slots[0]!)
    expect(draft.models).toHaveLength(1)
    expect(draft.models[0]!.alias).toBe('flux-1-schnell')
    expect(draft.models[0]!.defaultParams).toEqual({ steps: 4 })
    expect(draft.defaults.image).toBe('flux-1-schnell')

    // Toggle ON second image model -> preserves existing default; collision check generates -2
    api.enableCatalogSlot(slots[1]!)
    expect(draft.models).toHaveLength(2)
    expect(draft.defaults.image).toBe('flux-1-schnell')
    expect(api.makeUniqueAlias('flux-1-schnell')).toBe('flux-1-schnell-2')
    // 39-char alias without collision is NOT prematurely truncated
    const alias39 = 'flux-2-ultra-long-experimental-v99-edit'
    expect(alias39.length).toBe(39)
    expect(api.makeUniqueAlias(alias39)).toBe(alias39)

    // Toggle OFF default image model -> auto-promotes second enabled image model
    api.disableDraftModel(0)
    expect(draft.models.map((m) => m.alias)).toEqual(['flux-2-klein-9b'])
    expect(draft.defaults.image).toBe('flux-2-klein-9b')

    // Toggle OFF last image model -> clears default cleanly to ''
    api.disableDraftModel(0)
    expect(draft.models).toEqual([])
    expect(draft.defaults.image).toBe('')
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

    // 4) Success with query params (including includeDeprecated=true)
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
        'https://bot.example.com/p/workers-ai/api/catalog?category=chat&search=gemma&hideExperimental=true&includeDeprecated=true',
      ),
      params: {},
      authenticated: true,
    })
    expect(okRes.status).toBe(200)
    const body = (await okRes.json()) as { ok: boolean; total: number; models: Array<{ modelId: string; configured: boolean }> }
    expect(body.ok).toBe(true)
    expect(body.total).toBe(1)
    expect(body.models[0]!.modelId).toBe('@cf/google/gemma-4-26b-a4b-it')
    expect(body.models[0]!.configured).toBe(false)
    expect(modelsMock).toHaveBeenCalledWith({
      per_page: 100,
      page: 1,
      hide_experimental: true,
      search: 'gemma',
    })
  })

  it('handles GET /api/state (empty fresh install), PUT /api/config (enable-only persistence), and POST /api/config/reset', async () => {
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
      status: { bound: boolean; enabled: boolean; totalEnabled: number }
      config: ReturnType<typeof createDefaultConfig>
      modelsByCategory: Record<string, unknown[]>
      presets?: unknown
    }
    expect(state.ok).toBe(true)
    expect(state.status.bound).toBe(false)
    expect(state.status.enabled).toBe(true)
    expect(state.status.totalEnabled).toBe(0)
    expect(state.config.models).toEqual([])
    expect(state.modelsByCategory['chat']).toEqual([])
    expect(state.presets).toBeUndefined()

    const nextCfg = structuredClone(state.config)
    nextCfg.allowArbitraryModels = false
    nextCfg.defaultTimeoutMs = 12_000
    nextCfg.models.push(
      {
        alias: 'llama-3.3-70b',
        modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        category: 'chat',
        adapter: 'chat',
        label: 'Llama 3.3 70B',
        capabilities: ['text', 'tools'],
        enabled: true,
        isPreset: false,
      },
      {
        alias: 'should-be-dropped',
        modelId: '@cf/meta/llama-3.1-8b-instruct-fp8',
        category: 'chat',
        adapter: 'chat',
        label: 'Disabled',
        capabilities: ['text'],
        enabled: false,
        isPreset: true,
      },
    )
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
    const putData = (await putRes.json()) as {
      ok: boolean
      config: StoredConfig
      status: { allowArbitraryModels: boolean; defaultTimeoutMs: number; totalEnabled: number }
    }
    expect(putData.ok).toBe(true)
    expect(putData.status.allowArbitraryModels).toBe(false)
    expect(putData.status.defaultTimeoutMs).toBe(12_000)
    expect(putData.status.totalEnabled).toBe(1)
    expect(putData.config.models.map((m) => m.alias)).toEqual(['llama-3.3-70b'])
    expect(putData.config.defaults.chat).toBe('llama-3.3-70b')

    const badCfg = structuredClone(putData.config)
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

    const badDefCfg = structuredClone(putData.config)
    badDefCfg.defaults.chat = 'missing-alias'
    const badDefRes = await findRoute('PUT', '/api/config').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: badDefCfg }),
      }),
      params: {},
      authenticated: true,
    })
    expect(badDefRes.status).toBe(400)

    const wsOnlyCfg = structuredClone(putData.config)
    wsOnlyCfg.models.push({
      alias: 'deepgram-flux',
      modelId: '@cf/deepgram/flux',
      category: 'stt',
      adapter: 'stt-deepgram',
      label: 'Deepgram Flux',
      capabilities: ['stt'],
      enabled: true,
      isPreset: false,
    })
    const wsOnlyRes = await findRoute('PUT', '/api/config').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: wsOnlyCfg }),
      }),
      params: {},
      authenticated: true,
    })
    expect(wsOnlyRes.status).toBe(400)
    expect(((await wsOnlyRes.json()) as { error: string }).error).toContain('WebSocket')

    const resetRes = await findRoute('POST', '/api/config/reset').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/config/reset', { method: 'POST' }),
      params: {},
      authenticated: true,
    })
    expect(resetRes.status).toBe(200)
    const resetData = (await resetRes.json()) as {
      ok: boolean
      config: StoredConfig
      status: { allowArbitraryModels: boolean; totalEnabled: number }
    }
    expect(resetData.status.allowArbitraryModels).toBe(true)
    expect(resetData.status.totalEnabled).toBe(0)
    expect(resetData.config.models).toEqual([])
  })

  it('performs only 1 KV read in GET /api/state and avoids stale KV re-reads in PUT /api/config & POST /api/config/reset', async () => {
    const ctx = createMockContext(plugin)
    const getSpy = vi.spyOn(ctx.kv, 'get')

    // 1) GET /api/state: exactly 1 KV read
    const stateRes = await findRoute('GET', '/api/state').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/state'),
      params: {},
      authenticated: true,
    })
    expect(stateRes.status).toBe(200)
    expect(getSpy).toHaveBeenCalledTimes(1)

    // 2) Simulate eventually consistent KV: after put/delete, kv.get still returns STALE snapshot
    const initialCfg = createDefaultConfig()
    const stalePayload = JSON.stringify({ ...initialCfg, defaultTimeoutMs: 25_000, allowArbitraryModels: true })
    getSpy.mockResolvedValue(stalePayload)

    getSpy.mockClear()
    const updatedCfg = structuredClone(initialCfg)
    updatedCfg.defaultTimeoutMs = 13_000
    updatedCfg.allowArbitraryModels = false
    const putRes = await findRoute('PUT', '/api/config').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: updatedCfg }),
      }),
      params: {},
      authenticated: true,
    })
    expect(putRes.status).toBe(200)
    // Only 1 read before save (to bump version), ZERO re-reads after put!
    expect(getSpy).toHaveBeenCalledTimes(1)
    const putJson = (await putRes.json()) as {
      status: { defaultTimeoutMs: number; allowArbitraryModels: boolean }
      config: { defaultTimeoutMs: number }
    }
    expect(putJson.status.defaultTimeoutMs).toBe(13_000)
    expect(putJson.status.allowArbitraryModels).toBe(false)

    // 3) POST /api/config/reset: ZERO KV reads, immediately returns fresh defaults even if KV get is stale
    getSpy.mockResolvedValue(JSON.stringify({ ...initialCfg, allowArbitraryModels: false, enabled: false }))
    getSpy.mockClear()
    const resetRes = await findRoute('POST', '/api/config/reset').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/config/reset', { method: 'POST' }),
      params: {},
      authenticated: true,
    })
    expect(resetRes.status).toBe(200)
    expect(getSpy).toHaveBeenCalledTimes(0)
    const resetJson = (await resetRes.json()) as {
      status: { allowArbitraryModels: boolean; enabled: boolean; totalEnabled: number }
    }
    expect(resetJson.status.allowArbitraryModels).toBe(true)
    expect(resetJson.status.enabled).toBe(true)
    expect(resetJson.status.totalEnabled).toBe(0)
  })

  it('enforces UTF-8 byte cap via readStreamLimited in readJsonBody (returns 413 for multi-byte overflow)', async () => {
    const ctx = createMockContext(plugin)
    // 100,000 Chinese chars = 100k UTF-16 code units (< 256 KiB as .length) but 300,000 UTF-8 bytes (> 256 KiB)!
    const hugeUtf8Body = JSON.stringify({ prompt: '测'.repeat(100_000) })
    expect(hugeUtf8Body.length).toBeLessThan(256 * 1024)
    expect(new TextEncoder().encode(hugeUtf8Body).byteLength).toBeGreaterThan(256 * 1024)

    const res = await findRoute('POST', '/api/test/chat').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/test/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: hugeUtf8Body,
      }),
      params: {},
      authenticated: true,
    })
    expect(res.status).toBe(413)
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
    // Fresh install with 0 enabled models returns 400 unknown_model cleanly
    const emptyChatRes = await findRoute('POST', '/api/test/chat').handler({
      ctx,
      request: new Request('https://bot.example.com/p/workers-ai/api/test/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'hi' }),
      }),
      params: {},
      authenticated: true,
    })
    expect(emptyChatRes.status).toBe(400)
    expect(((await emptyChatRes.json()) as { code: string }).code).toBe('unknown_model')

    // Enable models in KV and run all 4 test endpoints
    await saveConfig(ctx, buildSeededTestConfig())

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

  it('runs /wai status with 0 enabled models hint and with enabled models + /wai test', async () => {
    // 1) Fresh install with 0 enabled models shows clear friendly hint guiding to 模型目录
    const emptyUnbound = await runCommand(plugin, 'wai', '', { session: { isBotAdmin: true } })
    expect(String(emptyUnbound.replies[0])).toContain('未绑定')
    expect(String(emptyUnbound.replies[0])).toContain('暂无（0 个）')
    expect(String(emptyUnbound.replies[0])).toContain('模型目录')

    // 2) With enabled models persisted in KV
    const ai = {
      run: vi.fn(async () => ({ response: '连通测试通过' })),
    } as unknown as Ai
    const boundCtx = createMockContext(plugin, { ai })
    await saveConfig(boundCtx, buildSeededTestConfig())

    const bound = await runCommand(plugin, 'wai', '', {
      session: { isBotAdmin: true },
      ctx: boundCtx,
    })
    expect(String(bound.replies[0])).toContain('已绑定')
    expect(String(bound.replies[0])).toContain('llama-3.3-70b')

    const testRun = await runCommand(plugin, 'wai', 'test 你好', {
      session: { isBotAdmin: true },
      ctx: boundCtx,
    })
    expect(String(testRun.replies[0])).toContain('测试成功')
    expect(String(testRun.replies[0])).toContain('连通测试通过')

    const unboundCtx = createMockContext(plugin)
    await saveConfig(unboundCtx, buildSeededTestConfig())
    const testUnbound = await runCommand(plugin, 'wai', 'test 你好', {
      session: { isBotAdmin: true },
      ctx: unboundCtx,
    })
    expect(String(testUnbound.replies[0])).toContain('测试失败')
  })
})

import { describe, expect, it } from 'vitest'
import { createMockContext } from '@qqbot/sdk/testing'
import {
  CONFIG_KEY,
  createDefaultConfig,
  loadConfig,
  normalizeConfig,
  resetConfig,
  sanitizeParams,
  saveConfig,
  validateConfig,
  type StoredModelEntry,
} from './config.js'
import { MODEL_CATEGORIES } from './contract.js'
import plugin from './index.js'
import {
  defaultCapabilitiesFor,
  inferAdapter,
  inferDefaultParams,
  isThinkingChatModel,
  isWebSocketOnlyModel,
} from './presets.js'

function makeModel(overrides: Partial<StoredModelEntry> = {}): StoredModelEntry {
  return {
    alias: 'llama-3.3-70b',
    modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    category: 'chat',
    adapter: 'chat',
    label: 'Llama 3.3 70B FP8 Fast',
    capabilities: ['text', 'tools', 'json'],
    defaultParams: { max_tokens: 1024 },
    enabled: true,
    isPreset: false,
    ...overrides,
  }
}

describe('config persistence, adapter inference & migration', () => {
  it('infers adapters, default params, websocket-only & thinking hints without hardcoded presets', () => {
    expect(inferAdapter('chat', '@cf/meta/llama-3.3-70b-instruct-fp8-fast')).toBe('chat')
    expect(inferAdapter('image', '@cf/black-forest-labs/flux-1-schnell')).toBe('image-flux')
    expect(inferAdapter('image', '@cf/black-forest-labs/flux-2-dev')).toBe('image-flux2')
    expect(inferAdapter('image', '@cf/black-forest-labs/flux-2-klein-4b')).toBe('image-flux2')
    expect(inferAdapter('image', '@cf/leonardo/lucid-origin')).toBe('image-sdxl')
    expect(inferAdapter('image-edit', '@cf/black-forest-labs/flux-2-klein-4b')).toBe('edit-flux2')
    expect(inferAdapter('image-edit', '@cf/black-forest-labs/flux-2-dev')).toBe('edit-flux2')
    expect(inferAdapter('image-edit', '@cf/custom/inpainting-v1')).toBe('edit-inpainting')
    expect(inferAdapter('image-edit', '@cf/custom/img2img-v1')).toBe('edit-img2img')
    expect(inferAdapter('stt', '@cf/deepgram/nova-3')).toBe('stt-deepgram')
    expect(inferAdapter('stt', '@cf/openai/whisper-large-v3-turbo')).toBe('stt-whisper-b64')
    expect(inferAdapter('stt', '@cf/openai/whisper')).toBe('stt-whisper-bytes')
    expect(isWebSocketOnlyModel('@cf/deepgram/flux')).toBe(true)
    expect(() => inferAdapter('stt', '@cf/deepgram/flux')).toThrow(/WebSocket/)
    expect(inferAdapter('tts', '@cf/deepgram/aura-2-en')).toBe('tts-aura')
    expect(inferAdapter('tts', '@cf/deepgram/aura-2-es')).toBe('tts-aura')
    expect(inferAdapter('tts', '@cf/myshell-ai/melotts')).toBe('tts-melotts')
    expect(inferAdapter('embedding', '@cf/baai/bge-m3')).toBe('embedding')

    expect(isThinkingChatModel('@cf/google/gemma-4-26b-a4b-it')).toBe(true)
    expect(isThinkingChatModel('@cf/qwen/qwen3-30b-a3b-fp8')).toBe(true)
    expect(isThinkingChatModel('@cf/meta/llama-3.3-70b-instruct-fp8-fast')).toBe(false)

    expect(defaultCapabilitiesFor('chat', 'chat')).toEqual(['text'])
    expect(defaultCapabilitiesFor('image-edit', 'edit-inpainting')).toEqual(['image-edit', 'inpainting'])
    expect(defaultCapabilitiesFor('image-edit', 'edit-flux2')).toEqual(['image-edit'])

    expect(inferDefaultParams('chat', 'chat', '@cf/meta/llama-3.3-70b-instruct-fp8-fast')).toEqual({ max_tokens: 1024 })
    expect(inferDefaultParams('image', 'image-flux', '@cf/black-forest-labs/flux-1-schnell')).toEqual({ steps: 4 })
    expect(inferDefaultParams('image', 'image-flux2', '@cf/black-forest-labs/flux-2-klein-9b')).toEqual({
      width: 1024,
      height: 1024,
    })
    expect(inferDefaultParams('tts', 'tts-aura', '@cf/deepgram/aura-2-en')).toEqual({
      speaker: 'luna',
      encoding: 'mp3',
    })
    expect(inferDefaultParams('tts', 'tts-aura', '@cf/deepgram/aura-2-es')).toEqual({
      speaker: 'celeste',
      encoding: 'mp3',
    })
    expect(inferDefaultParams('embedding', 'embedding', '@cf/baai/bge-m3')).toBeUndefined()
  })

  it('starts with an empty enable-only default config lazily without writing to KV on read', async () => {
    const ctx = createMockContext(plugin)
    const loaded = await loadConfig(ctx)

    expect(loaded.stored).toBe(false)
    expect(loaded.corrupt).toBe(false)
    expect(ctx.kv.data.size).toBe(0)
    expect(loaded.config.version).toBe(1)
    expect(loaded.config.enabled).toBe(true)
    expect(loaded.config.allowArbitraryModels).toBe(true)
    expect(loaded.config.defaultTimeoutMs).toBe(25_000)
    expect(loaded.config.models).toEqual([])
    expect(validateConfig(loaded.config)).toEqual([])

    for (const cat of MODEL_CATEGORIES) {
      expect(loaded.config.defaults[cat]).toBe('')
    }
  })

  it('migrates legacy v0.1.0 KV configs by dropping enabled:false placeholders while preserving enabled models, custom params & valid defaults', async () => {
    const ctx = createMockContext(plugin)
    const legacyPayload = {
      version: 3,
      enabled: true,
      defaultTimeoutMs: 18_000,
      allowArbitraryModels: false,
      defaults: {
        chat: 'gemma-custom',
        image: 'disabled-flux', // points to an enabled:false entry -> should heal to next enabled image model
        'image-edit': '', // empty while an enabled image-edit exists -> should auto-populate
        stt: 'disabled-stt', // points to enabled:false with no other stt -> should clear to ''
        tts: 'missing-tts',
        embedding: '',
      },
      models: [
        {
          alias: 'llama-disabled',
          modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
          category: 'chat',
          adapter: 'chat',
          label: 'Llama Disabled',
          capabilities: ['text'],
          enabled: false,
          isPreset: true,
        },
        {
          alias: 'gemma-custom',
          modelId: '@cf/google/gemma-4-26b-a4b-it',
          category: 'chat',
          adapter: 'chat',
          label: 'Gemma 4 Custom',
          capabilities: ['text', 'vision', 'reasoning'],
          defaultParams: { max_tokens: 2048, chat_template_kwargs: { enable_thinking: false } },
          enabled: true,
          isPreset: true,
        },
        {
          alias: 'disabled-flux',
          modelId: '@cf/black-forest-labs/flux-1-schnell',
          category: 'image',
          adapter: 'image-flux',
          label: 'Disabled Flux',
          capabilities: ['image'],
          enabled: false,
          isPreset: true,
        },
        {
          alias: 'my-flux2',
          modelId: '@cf/black-forest-labs/flux-2-klein-9b',
          category: 'image',
          adapter: 'image-flux2',
          label: 'My FLUX.2',
          capabilities: ['image'],
          enabled: true,
          isPreset: false,
        },
        {
          alias: 'my-edit',
          modelId: '@cf/black-forest-labs/flux-2-klein-9b',
          category: 'image-edit',
          adapter: 'edit-flux2',
          label: 'My Edit',
          capabilities: ['image-edit'],
          enabled: true,
          isPreset: true,
        },
        {
          alias: 'disabled-stt',
          modelId: '@cf/openai/whisper',
          category: 'stt',
          adapter: 'stt-whisper-bytes',
          label: 'Whisper',
          capabilities: ['stt'],
          enabled: false,
          isPreset: true,
        },
      ],
    }

    await ctx.kv.put(CONFIG_KEY, JSON.stringify(legacyPayload))
    const loaded = await loadConfig(ctx)

    expect(loaded.stored).toBe(true)
    expect(loaded.corrupt).toBe(false)
    expect(loaded.config.version).toBe(3)
    expect(loaded.config.defaultTimeoutMs).toBe(18_000)
    expect(loaded.config.allowArbitraryModels).toBe(false)
    expect(loaded.config.models.map((m) => m.alias)).toEqual(['gemma-custom', 'my-flux2', 'my-edit'])
    for (const m of loaded.config.models) {
      expect(m.enabled).toBe(true)
      expect(m.isPreset).toBe(false)
    }
    expect(loaded.config.models[0]!.defaultParams).toEqual({
      max_tokens: 2048,
      chat_template_kwargs: { enable_thinking: false },
    })
    expect(loaded.config.defaults).toEqual({
      chat: 'gemma-custom',
      image: 'my-flux2',
      'image-edit': 'my-edit',
      stt: '',
      tts: '',
      embedding: '',
    })
    expect(validateConfig(loaded.config)).toEqual([])
  })

  it('preserves safe nested objects & arrays in defaultParams while blocking prototype pollution, non-finite numbers, and excessive depth', async () => {
    const raw = JSON.parse(
      '{"max_tokens":1024,"chat_template_kwargs":{"enable_thinking":false},"stop":["\\n","END"],"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"nested":{"constructor":"x","ok":true},"deep":{"l2":{"l3":{"l4":42,"tooDeep":{"x":1}}}}}',
    ) as Record<string, unknown>
    raw['badNaN'] = Number.NaN
    raw['badInf'] = Number.POSITIVE_INFINITY
    raw['mixedArr'] = [1, Number.NaN, 'ok', Number.NEGATIVE_INFINITY]

    const sanitized = sanitizeParams(raw)
    expect(sanitized).toEqual({
      max_tokens: 1024,
      chat_template_kwargs: { enable_thinking: false },
      stop: ['\n', 'END'],
      nested: { ok: true },
      deep: { l2: { l3: { l4: 42 } } },
      mixedArr: [1, 'ok'],
    })
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(sanitized, '__proto__')).toBe(false)

    // Survives saveConfig + loadConfig round-trip
    const ctx = createMockContext(plugin)
    const cfg = createDefaultConfig()
    cfg.models.push(
      makeModel({
        alias: 'gemma-4-26b',
        modelId: '@cf/google/gemma-4-26b-a4b-it',
        label: 'Gemma 4 26B',
        defaultParams: {
          max_tokens: 1024,
          chat_template_kwargs: { enable_thinking: false },
          stop: ['\n'],
        },
      }),
    )
    await saveConfig(ctx, cfg)
    const loaded = await loadConfig(ctx)
    const loadedGemma = loaded.config.models.find((m) => m.alias === 'gemma-4-26b')!
    expect(loadedGemma.defaultParams).toEqual({
      max_tokens: 1024,
      chat_template_kwargs: { enable_thinking: false },
      stop: ['\n'],
    })
    expect(loaded.config.defaults.chat).toBe('gemma-4-26b')
  })

  it('persists only enabled models on saveConfig and resets cleanly to empty default', async () => {
    const ctx = createMockContext(plugin)
    const cfg = createDefaultConfig()
    cfg.defaultTimeoutMs = 15_000
    cfg.allowArbitraryModels = false
    cfg.models.push(
      makeModel({
        alias: 'custom-llama',
        modelId: '@cf/meta/llama-3.2-3b-instruct',
        label: 'Llama 3.2 3B',
        capabilities: ['text'],
        enabled: true,
      }),
      makeModel({
        alias: 'disabled-entry',
        modelId: '@cf/meta/llama-3.1-8b-instruct-fp8',
        label: 'Disabled Entry',
        capabilities: ['text'],
        enabled: false,
      }),
    )

    const saved = await saveConfig(ctx, cfg)
    expect(ctx.kv.data.has(CONFIG_KEY)).toBe(true)
    expect(saved.models.map((m) => m.alias)).toEqual(['custom-llama'])
    expect(saved.models.every((m) => m.enabled)).toBe(true)
    expect(saved.defaults.chat).toBe('custom-llama')

    const loaded = await loadConfig(ctx)
    expect(loaded.stored).toBe(true)
    expect(loaded.config.defaultTimeoutMs).toBe(15_000)
    expect(loaded.config.allowArbitraryModels).toBe(false)
    expect(loaded.config.models.map((m) => m.alias)).toEqual(['custom-llama'])

    await resetConfig(ctx)
    expect(ctx.kv.data.has(CONFIG_KEY)).toBe(false)
    const afterReset = await loadConfig(ctx)
    expect(afterReset.stored).toBe(false)
    expect(afterReset.config.models).toEqual([])
    expect(afterReset.config.defaults.chat).toBe('')
  })

  it('falls back safely to empty default when KV contains corrupt JSON', async () => {
    const ctx = createMockContext(plugin)
    await ctx.kv.put(CONFIG_KEY, '{broken-json')

    const loaded = await loadConfig(ctx)
    expect(loaded.corrupt).toBe(true)
    expect(loaded.config.models).toEqual([])
  })

  it('catches invalid aliases, bad model IDs, mismatched adapters, and invalid defaults', () => {
    const cfg = createDefaultConfig()
    cfg.defaultTimeoutMs = 500
    cfg.models.push(
      makeModel({ alias: 'bad alias!', modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' }),
      makeModel({ alias: 'bad-model-id', modelId: 'openai/gpt-4o' }),
      makeModel({ alias: 'bad-adapter', modelId: '@cf/meta/llama-3.1-8b-instruct-fp8', adapter: 'image-flux' }),
      makeModel({ alias: 'disabled-def', modelId: '@cf/meta/llama-3.2-1b-instruct', enabled: false }),
    )
    cfg.defaults.chat = 'non-existent'
    cfg.defaults.image = 'disabled-def'

    const issues = validateConfig(cfg)
    expect(issues.some((i) => i.path === 'defaultTimeoutMs')).toBe(true)
    expect(issues.some((i) => i.path === 'models[0].alias')).toBe(true)
    expect(issues.some((i) => i.path === 'models[1].modelId')).toBe(true)
    expect(issues.some((i) => i.path === 'models[2].adapter')).toBe(true)
    expect(issues.some((i) => i.path === 'defaults.chat')).toBe(true)
    expect(issues.some((i) => i.path === 'defaults.image')).toBe(true)

    // normalizeConfig({ repairDefaults: false }) preserves invalid defaults so PUT /api/config rejects them
    const rawDraft = normalizeConfig(
      {
        models: [makeModel({ alias: 'chat-ok' })],
        defaults: { chat: 'missing-alias' },
      },
      { repairDefaults: false },
    )
    expect(rawDraft.defaults.chat).toBe('missing-alias')
    expect(validateConfig(rawDraft).some((i) => i.path === 'defaults.chat')).toBe(true)
  })

  it('rejects duplicate aliases', () => {
    const cfg = createDefaultConfig()
    cfg.models.push(
      makeModel({ alias: 'dup-alias', modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' }),
      makeModel({ alias: 'dup-alias', modelId: '@cf/meta/llama-3.2-1b-instruct', label: 'Duplicate' }),
    )

    const issues = validateConfig(cfg)
    expect(issues.some((i) => i.message.includes('重复'))).toBe(true)
  })

  it('rejects WebSocket-only models such as @cf/deepgram/flux in validateConfig', () => {
    const cfg = createDefaultConfig()
    cfg.models.push(
      makeModel({
        alias: 'deepgram-flux',
        modelId: '@cf/deepgram/flux',
        category: 'stt',
        adapter: 'stt-deepgram',
        label: 'Deepgram Flux',
        capabilities: ['stt'],
      }),
      makeModel({
        alias: 'deepgram-flux-mixed',
        modelId: '@cf/Deepgram/Flux',
        category: 'stt',
        adapter: 'stt-deepgram',
        label: 'Deepgram Flux Mixed Case',
        capabilities: ['stt'],
      }),
    )

    const issues = validateConfig(cfg)
    expect(issues.some((i) => i.path === 'models[0].modelId' && /WebSocket/.test(i.message))).toBe(true)
    expect(issues.some((i) => i.path === 'models[1].modelId' && /WebSocket/.test(i.message))).toBe(true)
  })

  it('heals legacy KV containing WebSocket-only models and mismatched adapters on loadConfig while PUT validation still rejects them', async () => {
    const ctx = createMockContext(plugin)
    await ctx.kv.put(
      CONFIG_KEY,
      JSON.stringify({
        version: 2,
        enabled: true,
        defaultTimeoutMs: 25_000,
        allowArbitraryModels: true,
        defaults: { stt: 'dg-flux', chat: 'broken-cat' },
        models: [
          {
            alias: 'dg-flux',
            modelId: '@cf/deepgram/flux',
            category: 'stt',
            adapter: 'stt-deepgram',
            label: 'Deepgram Flux',
            capabilities: ['stt'],
            enabled: true,
          },
          {
            alias: 'whisper-ok',
            modelId: '@cf/openai/whisper-large-v3-turbo',
            category: 'stt',
            adapter: 'stt-whisper-b64',
            label: 'Whisper Turbo',
            capabilities: ['stt'],
            enabled: true,
          },
          {
            alias: 'broken-cat',
            modelId: '@cf/meta/llama-3.1-8b-instruct-fp8',
            category: 'unknown-legacy-cat',
            adapter: 'image-flux',
            label: 'Broken Cat',
            capabilities: ['image'],
            enabled: true,
          },
          {
            alias: 'broken-edit',
            modelId: '@cf/black-forest-labs/flux-2-dev',
            category: 'image-edit',
            adapter: 'chat',
            label: 'Broken Edit',
            capabilities: ['inpainting', 'tools'],
            enabled: true,
          },
          {
            alias: 'cross-cap-chat',
            modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
            category: 'chat',
            adapter: 'chat',
            label: 'Cross Cap Chat',
            capabilities: ['text', 'image', 'tools'],
            enabled: true,
          },
        ],
      }),
    )

    const loaded = await loadConfig(ctx)
    expect(loaded.config.models.map((m) => m.alias)).toEqual([
      'whisper-ok',
      'broken-cat',
      'broken-edit',
      'cross-cap-chat',
    ])
    expect(loaded.config.defaults.stt).toBe('whisper-ok')
    const brokenCat = loaded.config.models.find((m) => m.alias === 'broken-cat')
    expect(brokenCat?.category).toBe('chat')
    expect(brokenCat?.adapter).toBe('chat')
    expect(brokenCat?.capabilities).toEqual(['text'])
    const brokenEdit = loaded.config.models.find((m) => m.alias === 'broken-edit')
    expect(brokenEdit?.category).toBe('image-edit')
    expect(brokenEdit?.adapter).toBe('edit-flux2')
    expect(brokenEdit?.capabilities).toEqual(['image-edit'])
    const crossCapChat = loaded.config.models.find((m) => m.alias === 'cross-cap-chat')
    expect(crossCapChat?.capabilities).toEqual(['text', 'tools'])
    expect(validateConfig(loaded.config)).toEqual([])

    const unhealed = normalizeConfig(
      {
        models: [
          {
            alias: 'dg-flux',
            modelId: '@cf/deepgram/flux',
            category: 'stt',
            adapter: 'stt-deepgram',
            enabled: true,
          },
          {
            alias: 'mismatched',
            modelId: '@cf/meta/llama-3.1-8b-instruct-fp8',
            category: 'chat',
            adapter: 'image-flux',
            enabled: true,
          },
        ],
      },
      { repairDefaults: false },
    )
    const unhealedIssues = validateConfig(unhealed)
    expect(unhealedIssues.some((i) => i.path === 'models[0].modelId' && /WebSocket/.test(i.message))).toBe(true)
    expect(unhealedIssues.some((i) => i.path === 'models[1].adapter')).toBe(true)
  })
})

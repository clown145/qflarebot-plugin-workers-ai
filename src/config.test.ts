import { describe, expect, it } from 'vitest'
import { createMockContext } from '@qqbot/sdk/testing'
import {
  CONFIG_KEY,
  createDefaultConfig,
  loadConfig,
  resetConfig,
  saveConfig,
  validateConfig,
} from './config.js'
import { MODEL_CATEGORIES } from './contract.js'
import plugin from './index.js'

describe('config persistence & validation', () => {
  it('returns curated defaults lazily without writing to KV on read', async () => {
    const ctx = createMockContext(plugin)
    const loaded = await loadConfig(ctx)

    expect(loaded.stored).toBe(false)
    expect(loaded.corrupt).toBe(false)
    expect(ctx.kv.data.size).toBe(0)
    expect(loaded.config.enabled).toBe(true)
    expect(validateConfig(loaded.config)).toEqual([])

    for (const cat of MODEL_CATEGORIES) {
      expect(loaded.config.defaults[cat]).toBeTruthy()
      const enabledInCat = loaded.config.models.filter((m) => m.category === cat && m.enabled)
      expect(enabledInCat.length).toBeGreaterThanOrEqual(1)
    }
  })

  it('persists saved config to KV and resets cleanly', async () => {
    const ctx = createMockContext(plugin)
    const cfg = createDefaultConfig()
    cfg.defaultTimeoutMs = 15_000
    cfg.allowArbitraryModels = false
    cfg.models.push({
      alias: 'custom-llama',
      modelId: '@cf/meta/llama-3.2-3b-instruct',
      category: 'chat',
      adapter: 'chat',
      label: 'Llama 3.2 3B',
      capabilities: ['text'],
      enabled: true,
      isPreset: false,
    })

    expect(validateConfig(cfg)).toEqual([])
    await saveConfig(ctx, cfg)
    expect(ctx.kv.data.has(CONFIG_KEY)).toBe(true)

    const loaded = await loadConfig(ctx)
    expect(loaded.stored).toBe(true)
    expect(loaded.config.defaultTimeoutMs).toBe(15_000)
    expect(loaded.config.allowArbitraryModels).toBe(false)
    expect(loaded.config.models.some((m) => m.alias === 'custom-llama')).toBe(true)

    await resetConfig(ctx)
    expect(ctx.kv.data.has(CONFIG_KEY)).toBe(false)
    const afterReset = await loadConfig(ctx)
    expect(afterReset.stored).toBe(false)
    expect(afterReset.config.models.some((m) => m.alias === 'custom-llama')).toBe(false)
  })

  it('falls back safely when KV contains corrupt JSON', async () => {
    const ctx = createMockContext(plugin)
    await ctx.kv.put(CONFIG_KEY, '{broken-json')

    const loaded = await loadConfig(ctx)
    expect(loaded.corrupt).toBe(true)
    expect(loaded.config.models.length).toBeGreaterThan(0)
  })

  it('catches invalid aliases, bad model IDs, mismatched adapters, and disabled defaults', () => {
    const cfg = createDefaultConfig()
    cfg.defaultTimeoutMs = 500
    cfg.models[0]!.alias = 'bad alias!'
    cfg.models[1]!.modelId = 'openai/gpt-4o'
    cfg.models[2]!.adapter = 'image-flux' // chat model with image adapter
    cfg.defaults.chat = 'non-existent'

    const issues = validateConfig(cfg)
    expect(issues.some((i) => i.path === 'defaultTimeoutMs')).toBe(true)
    expect(issues.some((i) => i.path === 'models[0].alias')).toBe(true)
    expect(issues.some((i) => i.path === 'models[1].modelId')).toBe(true)
    expect(issues.some((i) => i.path === 'models[2].adapter')).toBe(true)
    expect(issues.some((i) => i.path === 'defaults.chat')).toBe(true)
  })

  it('rejects duplicate aliases', () => {
    const cfg = createDefaultConfig()
    cfg.models.push({
      alias: cfg.models[0]!.alias,
      modelId: '@cf/meta/llama-3.2-1b-instruct',
      category: 'chat',
      adapter: 'chat',
      label: 'Duplicate',
      capabilities: ['text'],
      enabled: true,
      isPreset: false,
    })

    const issues = validateConfig(cfg)
    expect(issues.some((i) => i.message.includes('重复'))).toBe(true)
  })
})

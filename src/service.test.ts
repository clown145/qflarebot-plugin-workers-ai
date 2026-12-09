import { describe, expect, it, vi } from 'vitest'
import { createMockContext } from '@qqbot/sdk/testing'
import { uint8ArrayToBase64 } from './binary.js'
import {
  ALIAS_PATTERN,
  createDefaultConfig,
  saveConfig,
  type StoredConfig,
  type StoredModelEntry,
} from './config.js'
import { WorkersAIError } from './contract.js'
import plugin from './index.js'
import { createWorkersAIService, deriveSuggestedAlias } from './service.js'

const BASE_TEST_MODELS: StoredModelEntry[] = [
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
    alias: 'gemma-4-26b',
    modelId: '@cf/google/gemma-4-26b-a4b-it',
    category: 'chat',
    adapter: 'chat',
    label: 'Gemma 4 26B A4B IT',
    capabilities: ['text', 'vision', 'tools', 'json', 'reasoning'],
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
    alias: 'flux-2-klein',
    modelId: '@cf/black-forest-labs/flux-2-klein-9b',
    category: 'image',
    adapter: 'image-flux2',
    label: 'FLUX.2 [klein] 9B',
    capabilities: ['image'],
    defaultParams: { width: 1024, height: 1024 },
    enabled: true,
    isPreset: false,
  },
  {
    alias: 'flux-2-klein-edit',
    modelId: '@cf/black-forest-labs/flux-2-klein-9b',
    category: 'image-edit',
    adapter: 'edit-flux2',
    label: 'FLUX.2 [klein] 9B 改图',
    capabilities: ['image-edit'],
    defaultParams: { width: 1024, height: 1024 },
    enabled: true,
    isPreset: false,
  },
  {
    alias: 'whisper-turbo',
    modelId: '@cf/openai/whisper-large-v3-turbo',
    category: 'stt',
    adapter: 'stt-whisper-b64',
    label: 'Whisper Large v3 Turbo',
    capabilities: ['stt'],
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

function buildSeededConfig(extraModels: StoredModelEntry[] = [], overrides: Partial<StoredConfig> = {}): StoredConfig {
  const cfg = createDefaultConfig()
  cfg.models = [...structuredClone(BASE_TEST_MODELS), ...extraModels]
  cfg.defaults = {
    chat: 'llama-3.3-70b',
    image: 'flux-schnell',
    'image-edit': 'flux-2-klein-edit',
    stt: 'whisper-turbo',
    tts: 'aura-2-en',
    embedding: 'bge-m3',
  }
  return { ...cfg, ...overrides }
}

async function createSeededContext(
  ai?: Ai,
  extraModels: StoredModelEntry[] = [],
  overrides: Partial<StoredConfig> = {},
) {
  const ctx = createMockContext(plugin, ai ? { ai } : undefined)
  await saveConfig(ctx, buildSeededConfig(extraModels, overrides))
  return ctx
}

function mockAi(
  runImpl: (model: string, input: Record<string, unknown>, opts?: AiOptions) => unknown | Promise<unknown>,
  modelsImpl?: (params?: AiModelsSearchParams) => unknown | Promise<unknown>,
) {
  const run = vi.fn(
    async (model: string, input: Record<string, unknown>, opts?: AiOptions) => runImpl(model, input, opts),
  )
  const models = modelsImpl ? vi.fn(async (params?: AiModelsSearchParams) => modelsImpl(params)) : undefined
  return {
    ai: { run, ...(models ? { models } : {}) } as unknown as Ai,
    run,
    models,
  }
}

describe('WorkersAIService', () => {
  describe('chat modality', () => {
    it('normalizes legacy Workers AI response, preserves required content and tool description', async () => {
      const { ai, run } = mockAi(() => ({
        response: '正在查天气',
        tool_calls: [{ name: 'get_weather', arguments: { city: 'Shanghai' } }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }))
      const ctx = await createSeededContext(ai)
      const service = createWorkersAIService(ctx)

      const toolParamSchema = { type: 'object', properties: { city: { type: 'string' } } }
      const res = await service.chat({
        messages: [
          { role: 'user', content: '上海天气怎么样？' },
          // Assistant tool_calls turn with omitted content MUST still serialize content: ''
          {
            role: 'assistant',
            tool_calls: [{ id: 'tc_1', name: 'get_weather', arguments: '{"city":"Shanghai"}' }],
          },
          { role: 'tool', tool_call_id: 'tc_1', content: '{"temp":22}' },
        ],
        tools: [
          {
            name: 'get_weather',
            parameters: toolParamSchema,
          },
        ],
        tool_choice: { name: 'get_weather' },
        temperature: 0.2,
        json: true,
      })

      expect(run).toHaveBeenCalledTimes(1)
      const [model, input, opts] = run.mock.calls[0]!
      expect(model).toBe('@cf/meta/llama-3.3-70b-instruct-fp8-fast')
      expect(opts?.signal).toBeInstanceOf(AbortSignal)
      expect(input['response_format']).toEqual({ type: 'json_object' })
      expect(input['tool_choice']).toEqual({ type: 'function', function: { name: 'get_weather' } })
      const sentMsgs = input['messages'] as Array<Record<string, unknown>>
      expect(sentMsgs[1]!['content']).toBe('')
      expect(input['tools']).toEqual([
        {
          type: 'function',
          function: {
            name: 'get_weather',
            description: '',
            parameters: { type: 'object', properties: { city: { type: 'string', description: '' } } },
          },
        },
      ])
      // Must NOT mutate caller's original tool parameters schema!
      expect('description' in toolParamSchema.properties.city).toBe(false)

      expect(res.text).toBe('正在查天气')
      expect(res.alias).toBe('llama-3.3-70b')
      expect(res.model).toBe('@cf/meta/llama-3.3-70b-instruct-fp8-fast')
      expect(res.finish_reason).toBe('tool_calls')
      expect(res.tool_calls).toEqual([
        { id: 'call_1', name: 'get_weather', arguments: '{"city":"Shanghai"}' },
      ])
      expect(res.usage).toEqual({ input_tokens: 12, output_tokens: 8, total_tokens: 20 })
    })

    it('normalizes OpenAI-compatible response with reasoning_content and OpenAI tool_calls (Gemma 4 / Qwen 3)', async () => {
      const { ai } = mockAi(() => ({
        choices: [
          {
            message: {
              content: '答案是 42',
              reasoning_content: '先算 6 * 7 = 42',
              tool_calls: [
                {
                  id: 'tc_99',
                  type: 'function',
                  function: { name: 'record', arguments: '{"value":42}' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 },
      }))
      const ctx = await createSeededContext(ai)
      const service = createWorkersAIService(ctx)

      const res = await service.chat({
        model: 'gemma-4-26b',
        messages: [
          { role: 'user', content: [{ type: 'text', text: '6 乘以 7 等于多少？' }] },
        ],
      })

      expect(res.model).toBe('@cf/google/gemma-4-26b-a4b-it')
      expect(res.text).toBe('答案是 42')
      expect(res.reasoning).toBe('先算 6 * 7 = 42')
      expect(res.finish_reason).toBe('tool_calls')
      expect(res.tool_calls).toEqual([{ id: 'tc_99', name: 'record', arguments: '{"value":42}' }])
      expect(res.usage).toEqual({ input_tokens: 30, output_tokens: 15, total_tokens: 45 })
    })

    it('inlines remote HTTPS vision URLs via SSRF-checked fetch, drops detail, and rejects unsupported parts', async () => {
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
      const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } }),
      )
      const { ai, run } = mockAi(() => ({ response: '这是一只猫' }))
      const ctx = await createSeededContext(ai)
      const service = createWorkersAIService(ctx, { fetchImpl: mockFetch })

      const res = await service.chat({
        model: 'gemma-4-26b',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: '图里是什么？' },
              { type: 'image', url: 'https://cdn.example.com/cat.png', detail: 'high' },
              { type: 'image', data: 'AQID', media_type: 'image/jpeg', detail: 'low' },
            ],
          },
        ],
      })
      expect(res.text).toBe('这是一只猫')
      expect(mockFetch).toHaveBeenCalledTimes(1)
      const sentMsgs = run.mock.calls[0]![1]['messages'] as Array<Record<string, unknown>>
      expect(sentMsgs[0]!['content']).toEqual([
        { type: 'text', text: '图里是什么？' },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${uint8ArrayToBase64(pngBytes)}` } },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQID' } },
      ])

      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'image', url: 'https://169.254.169.254/a.png' }] }],
        }),
      ).rejects.toMatchObject({ code: 'ssrf_blocked' })

      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'image', url: 'https://metadata/computeMetadata/v1/' }] }],
        }),
      ).rejects.toMatchObject({ code: 'ssrf_blocked' })

      // Presigned URL query strings must not leak into upstream fetch errors
      const leakyFetch = vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new Error('connect failed https://cdn.example.com/p.png?X-Amz-Signature=topsecret999'))
      const leakyService = createWorkersAIService(ctx, { fetchImpl: leakyFetch })
      let chatFetchErr: unknown
      try {
        await leakyService.chat({
          messages: [
            {
              role: 'user',
              content: [{ type: 'image', url: 'https://cdn.example.com/p.png?X-Amz-Signature=topsecret999' }],
            },
          ],
        })
      } catch (err) {
        chatFetchErr = err
      }
      expect(chatFetchErr).toBeInstanceOf(WorkersAIError)
      expect((chatFetchErr as WorkersAIError).code).toBe('upstream')
      expect((chatFetchErr as WorkersAIError).message).not.toContain('topsecret999')
      expect((chatFetchErr as WorkersAIError).message).toContain('https://cdn.example.com/p.png')

      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'audio', data: 'AQID' }] }],
        }),
      ).rejects.toMatchObject({ code: 'unsupported' })
    })

    it('validates chat multimodal data URIs, media_type, tool_call_id, image role, refusal & string output', async () => {
      const { ai, run } = mockAi((_m, input) => {
        const msgs = input['messages'] as Array<{ content: unknown }>
        if (msgs[0]?.content === 'refusal-test') {
          return {
            choices: [{ message: { role: 'assistant', content: null, refusal: 'I cannot assist with that.' }, finish_reason: 'stop' }],
          }
        }
        if (msgs[0]?.content === 'string-test') {
          return 'plain string output'
        }
        return { response: 'ok' }
      })
      const ctx = await createSeededContext(ai)
      const service = createWorkersAIService(ctx)

      // Uppercase DATA: URI and whitespace-only url falling through to part.data
      await service.chat({
        model: 'gemma-4-26b',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', url: 'DATA:IMAGE/PNG;base64,AQID' },
              { type: 'image', url: '   ', data: 'AQID', media_type: 'image/webp' },
            ],
          },
        ],
      })
      const sentMsgs = run.mock.calls[0]![1]['messages'] as Array<{ content: unknown }>
      expect(sentMsgs[0]!.content).toEqual([
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } },
        { type: 'image_url', image_url: { url: 'data:image/webp;base64,AQID' } },
      ])
      expect(run.mock.calls[0]![1]['tool_choice']).toBeUndefined()

      // Rejects SVG / disallowed MIME / non-base64 data URI / bad base64 / oversized payload
      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'image', url: 'data:image/svg+xml;base64,PHN2Zz4=' }] }],
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })
      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'image', url: 'data:image/png,raw-not-base64' }] }],
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })
      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'image', url: 'data:image/png;base64,!!!invalid!!!' }] }],
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })
      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'image', data: 'AQID', media_type: 'image/svg+xml' }] }],
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })
      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'image', data: 'AQID', media_type: 'image/png;evil=1' }] }],
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })
      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'image', data: '!!!bad!!!', media_type: 'image/png' }] }],
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })
      // Rejects nested and whitespace-obfuscated data: URIs in both part.url and part.data
      for (const payload of [
        'data:image/png;base64,data:image/svg+xml;base64,AQID',
        'data:image/png;base64,d\nata:image/svg+xml;base64,AQID',
      ]) {
        await expect(
          service.chat({
            messages: [{ role: 'user', content: [{ type: 'image', url: payload }] }],
          }),
        ).rejects.toMatchObject({ code: 'bad_request' })
        await expect(
          service.chat({
            messages: [{ role: 'user', content: [{ type: 'image', data: payload, media_type: 'image/png' }] }],
          }),
        ).rejects.toMatchObject({ code: 'bad_request' })
      }
      for (const obfuscated of ['d\nata:image/png;base64,AQID', 'd\nata:image/svg+xml;base64,AQID']) {
        // part.url falls through to assertSafeHttpsUrl (WHATWG URL strips \n -> rejects non-HTTPS data: protocol)
        await expect(
          service.chat({
            messages: [{ role: 'user', content: [{ type: 'image', url: obfuscated }] }],
          }),
        ).rejects.toMatchObject({ code: 'ssrf_blocked' })
        // part.data must reject as invalid raw Base64 instead of re-running stripDataUri()
        await expect(
          service.chat({
            messages: [{ role: 'user', content: [{ type: 'image', data: obfuscated, media_type: 'image/png' }] }],
          }),
        ).rejects.toMatchObject({ code: 'bad_request' })
      }
      // Oversized (> 6 MiB) data URI rejected cleanly
      const overLimitB64 = 'A'.repeat(8_500_000)
      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'image', url: `data:image/png;base64,${overLimitB64}` }] }],
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })

      // Rejects image parts on non-user roles
      await expect(
        service.chat({
          messages: [{ role: 'assistant', content: [{ type: 'image', data: 'AQID', media_type: 'image/png' }] }],
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })

      // Rejects tool message with missing or whitespace tool_call_id
      await expect(
        service.chat({
          messages: [{ role: 'tool', content: '{"ok":true}' }],
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })
      await expect(
        service.chat({
          messages: [{ role: 'tool', tool_call_id: '   ', content: '{"ok":true}' }],
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })

      // Handles refusal & top-level string responses
      const refusalRes = await service.chat({ messages: [{ role: 'user', content: 'refusal-test' }] })
      expect(refusalRes.text).toBe('I cannot assist with that.')

      const stringRes = await service.chat({ messages: [{ role: 'user', content: 'string-test' }] })
      expect(stringRes.text).toBe('plain string output')
    })
  })

  describe('image generation modality', () => {
    it('strictly limits FLUX.1 schnell payload to prompt and steps clamped to [1, 8]', async () => {
      const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
      const b64 = uint8ArrayToBase64(jpegBytes)
      const { ai, run } = mockAi(() => ({ image: b64 }))
      const ctx = await createSeededContext(ai)
      const service = createWorkersAIService(ctx)

      const res = await service.generateImage({
        prompt: 'a glowing lantern',
        steps: 25, // must clamp to 8
        width: 512,
        height: 512,
        seed: 7,
        negative_prompt: 'blurry',
        guidance: 7.5,
      })

      const [model, input, opts] = run.mock.calls[0]!
      expect(model).toBe('@cf/black-forest-labs/flux-1-schnell')
      expect(input).toEqual({ prompt: 'a glowing lantern', steps: 8 })
      expect(opts?.returnRawResponse).toBeUndefined()
      expect(res.base64).toBe(b64)
      expect(res.contentType).toBe('image/jpeg')
      expect(res.byteSize).toBe(jpegBytes.byteLength)
    })

    it('sends FLUX.2 text-to-image as multipart FormData without steps override on klein', async () => {
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xaa])
      let parsedForm: FormData | undefined
      const { ai, run } = mockAi(async (_model, input) => {
        const mp = input['multipart'] as { body: ReadableStream<Uint8Array>; contentType: string }
        expect(mp).toBeTruthy()
        expect(mp.contentType).toContain('multipart/form-data')
        parsedForm = await new Response(mp.body, { headers: { 'content-type': mp.contentType } }).formData()
        return { image: uint8ArrayToBase64(pngBytes) }
      })
      const ctx = await createSeededContext(ai)
      const service = createWorkersAIService(ctx)

      const res = await service.generateImage({
        model: 'flux-2-klein',
        prompt: 'alps at sunset',
        width: 768,
        height: 512,
        steps: 10, // omitted for flux-2-klein fixed-step model
        seed: 42,
      })

      expect(run.mock.calls[0]![0]).toBe('@cf/black-forest-labs/flux-2-klein-9b')
      expect(parsedForm?.get('prompt')).toBe('alps at sunset')
      expect(parsedForm?.get('width')).toBe('768')
      expect(parsedForm?.get('height')).toBe('512')
      expect(parsedForm?.get('seed')).toBe('42')
      expect(parsedForm?.get('steps')).toBeNull()
      expect(res.contentType).toBe('image/png')
    })

    it('enables returnRawResponse for phoenix-1.0, clamps steps per Leonardo/SDXL model, and omits negative_prompt on lucid-origin', async () => {
      const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])
      const { ai, run } = mockAi((model) => {
        if (model === '@cf/leonardo/phoenix-1.0') {
          return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } })
        }
        if (model === '@cf/leonardo/lucid-origin') {
          return { image: uint8ArrayToBase64(pngBytes) }
        }
        return new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(pngBytes)
            c.close()
          },
        })
      })
      const ctx = await createSeededContext(ai, [
        {
          alias: 'phoenix-1.0',
          modelId: '@cf/leonardo/phoenix-1.0',
          category: 'image',
          adapter: 'image-sdxl',
          label: 'Leonardo Phoenix 1.0',
          capabilities: ['image'],
          defaultParams: { num_steps: 20, guidance: 2 },
          enabled: true,
          isPreset: false,
        },
        {
          alias: 'lucid-origin',
          modelId: '@cf/leonardo/lucid-origin',
          category: 'image',
          adapter: 'image-sdxl',
          label: 'Leonardo Lucid Origin',
          capabilities: ['image'],
          defaultParams: { num_steps: 20, guidance: 4.5 },
          enabled: true,
          isPreset: false,
        },
        {
          alias: 'custom-sdxl',
          modelId: '@cf/lykon/dreamshaper-8-lcm',
          category: 'image',
          adapter: 'image-sdxl',
          label: 'Dreamshaper',
          capabilities: ['image'],
          enabled: true,
          isPreset: false,
        },
      ])
      const service = createWorkersAIService(ctx)

      // 1) phoenix-1.0: returnRawResponse: true, num_steps [1, 50], supports negative_prompt
      const phoenixRes = await service.generateImage({
        model: 'phoenix-1.0',
        prompt: 'mountain sunrise',
        negative_prompt: 'blurry',
        steps: 80, // must clamp to 50
        guidance: 3.5,
      })
      const [phoenixModel, phoenixInput, phoenixOpts] = run.mock.calls[0]!
      expect(phoenixModel).toBe('@cf/leonardo/phoenix-1.0')
      expect(phoenixOpts?.returnRawResponse).toBe(true)
      expect(phoenixInput).toEqual({
        prompt: 'mountain sunrise',
        negative_prompt: 'blurry',
        num_steps: 50,
        guidance: 3.5,
      })
      expect(phoenixRes.contentType).toBe('image/jpeg')
      expect(phoenixRes.byteSize).toBe(jpegBytes.byteLength)

      // 2) lucid-origin: returnRawResponse NOT set (JSON model), num_steps [1, 40], negative_prompt omitted
      const lucidRes = await service.generateImage({
        model: 'lucid-origin',
        prompt: 'forest mist',
        negative_prompt: 'should be stripped',
        extra_body: { negative_prompt: 'also stripped' },
        steps: 60, // must clamp to 40
        guidance: 4.5,
      })
      const [lucidModel, lucidInput, lucidOpts] = run.mock.calls[1]!
      expect(lucidModel).toBe('@cf/leonardo/lucid-origin')
      expect(lucidOpts?.returnRawResponse).toBeUndefined()
      expect(lucidInput).toEqual({
        prompt: 'forest mist',
        num_steps: 40,
        guidance: 4.5,
      })
      expect(lucidRes.contentType).toBe('image/png')

      // 3) generic SDXL: num_steps [1, 20], supports negative_prompt
      await service.generateImage({
        model: 'custom-sdxl',
        prompt: 'ocean waves',
        negative_prompt: 'text',
        steps: 35, // must clamp to 20
      })
      expect(run.mock.calls[2]![1]).toEqual({
        prompt: 'ocean waves',
        negative_prompt: 'text',
        num_steps: 20,
      })
      expect(run.mock.calls[2]![2]?.returnRawResponse).toBeUndefined()

      // 4) Passing flux-2-dev as arbitrary image model does NOT inherit image-edit preset metadata
      const flux2DevResolved = await service.resolve('image', '@cf/black-forest-labs/flux-2-dev')
      expect(flux2DevResolved.category).toBe('image')
      expect(flux2DevResolved.adapter).toBe('image-flux2')
      expect(flux2DevResolved.capabilities).toEqual(['image'])
      expect(flux2DevResolved.isPreset).toBe(false)
    })
  })

  describe('image edit modality (FLUX.2 multipart + legacy custom adapters)', () => {
    it('uses FLUX.2 Klein multipart FormData with input_image_0 by default and rejects SSRF / mask', async () => {
      const inputPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x11, 0x22])
      const outputPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x99])
      let parsedForm: FormData | undefined
      const { ai, run } = mockAi(async (_model, input) => {
        const mp = input['multipart'] as { body: ReadableStream<Uint8Array>; contentType: string }
        parsedForm = await new Response(mp.body, { headers: { 'content-type': mp.contentType } }).formData()
        return { image: uint8ArrayToBase64(outputPng) }
      })
      const ctx = await createSeededContext(ai)
      const service = createWorkersAIService(ctx)

      const res = await service.editImage({
        prompt: 'turn into oil painting',
        image: inputPng,
        width: 1024,
        height: 1024,
        seed: 9,
      })

      expect(run.mock.calls[0]![0]).toBe('@cf/black-forest-labs/flux-2-klein-9b')
      expect(parsedForm?.get('prompt')).toBe('turn into oil painting')
      expect(parsedForm?.get('width')).toBe('1024')
      expect(parsedForm?.get('height')).toBe('1024')
      expect(parsedForm?.get('seed')).toBe('9')
      const file = parsedForm?.get('input_image_0') as Blob | null
      expect(file).toBeTruthy()
      expect(file!.type).toBe('image/png')
      expect(Array.from(new Uint8Array(await file!.arrayBuffer()))).toEqual(Array.from(inputPng))
      expect(res.contentType).toBe('image/png')

      // FLUX.2 rejects mask cleanly with unsupported
      await expect(
        service.editImage({
          prompt: 'replace sky',
          image: inputPng,
          mask: new Uint8Array([255, 0, 255]),
        }),
      ).rejects.toMatchObject({ code: 'unsupported' })

      // SSRF blocked
      await expect(
        service.editImage({
          prompt: 'edit',
          image: { url: 'http://127.0.0.1/internal.png' },
        }),
      ).rejects.toMatchObject({ code: 'ssrf_blocked' })
    })

    it('sends steps for flux-2-dev-edit multipart', async () => {
      const inputPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x33])
      let parsedForm: FormData | undefined
      const { ai, run } = mockAi(async (_model, input) => {
        const mp = input['multipart'] as { body: ReadableStream<Uint8Array>; contentType: string }
        parsedForm = await new Response(mp.body, { headers: { 'content-type': mp.contentType } }).formData()
        return { image: uint8ArrayToBase64(inputPng) }
      })
      const ctx = await createSeededContext(ai, [
        {
          alias: 'flux-2-dev-edit',
          modelId: '@cf/black-forest-labs/flux-2-dev',
          category: 'image-edit',
          adapter: 'edit-flux2',
          label: 'FLUX.2 [dev] 改图',
          capabilities: ['image-edit'],
          defaultParams: { width: 1024, height: 1024, steps: 20 },
          enabled: true,
          isPreset: false,
        },
      ])
      const service = createWorkersAIService(ctx)

      await service.editImage({
        model: 'flux-2-dev-edit',
        prompt: 'cyberpunk portrait',
        image: inputPng,
        steps: 24,
      })

      expect(run.mock.calls[0]![0]).toBe('@cf/black-forest-labs/flux-2-dev')
      expect(parsedForm?.get('steps')).toBe('24')
      expect(parsedForm?.get('input_image_0')).toBeTruthy()
    })

    it('prefers image_b64 for custom edit-img2img and requires mask for custom edit-inpainting', async () => {
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const { ai, run } = mockAi(() => pngBytes)
      const ctx = createMockContext(plugin, { ai })
      const cfg = createDefaultConfig()
      cfg.models.push(
        {
          alias: 'custom-img2img',
          modelId: '@cf/custom/img2img-model',
          category: 'image-edit',
          adapter: 'edit-img2img',
          label: 'Custom Img2Img',
          capabilities: ['image-edit'],
          enabled: true,
          isPreset: false,
        },
        {
          alias: 'custom-inpaint',
          modelId: '@cf/custom/inpaint-model',
          category: 'image-edit',
          adapter: 'edit-inpainting',
          label: 'Custom Inpaint',
          capabilities: ['image-edit', 'inpainting'],
          enabled: true,
          isPreset: false,
        },
      )
      await saveConfig(ctx, cfg)
      const service = createWorkersAIService(ctx)

      const src = new Uint8Array([1, 2, 3, 4])
      await service.editImage({
        model: 'custom-img2img',
        prompt: 'watercolor',
        image: src,
        steps: 99,
      })
      expect(run.mock.calls[0]![1]['image_b64']).toBe(uint8ArrayToBase64(src))
      expect(run.mock.calls[0]![1]['image']).toBeUndefined()
      expect(run.mock.calls[0]![1]['num_steps']).toBe(20)

      await expect(
        service.editImage({
          model: 'custom-inpaint',
          prompt: 'add sunglasses',
          image: src,
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })

      await service.editImage({
        model: 'custom-inpaint',
        prompt: 'add sunglasses',
        image: src,
        mask: new Uint8Array([255, 0, 255]),
      })
      expect(run.mock.calls[1]![1]['image']).toEqual([1, 2, 3, 4])
      expect(run.mock.calls[1]![1]['mask']).toEqual([255, 0, 255])
    })
  })

  describe('STT modality', () => {
    it('gates language/initial_prompt/vad_filter to whisper-turbo only, supports whisper bytes and Deepgram Nova 3', async () => {
      const audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45])
      const { ai, run } = mockAi((model) => {
        if (model.includes('turbo')) {
          return {
            text: '你好世界',
            transcription_info: { language: 'zh' },
            segments: [{ id: 0, start: 0, end: 1.5, text: '你好世界' }],
          }
        }
        if (model.includes('nova-3')) {
          return {
            results: {
              channels: [
                {
                  detected_language: 'en',
                  alternatives: [
                    {
                      transcript: 'hello deepgram nova',
                      words: [{ word: 'hello' }, { word: 'deepgram' }, { word: 'nova' }],
                    },
                  ],
                },
              ],
            },
          }
        }
        return { text: 'hello world', word_count: 2 }
      })
      const ctx = await createSeededContext(ai, [
        {
          alias: 'whisper',
          modelId: '@cf/openai/whisper',
          category: 'stt',
          adapter: 'stt-whisper-bytes',
          label: 'Whisper',
          capabilities: ['stt'],
          enabled: true,
          isPreset: false,
        },
        {
          alias: 'nova-3',
          modelId: '@cf/deepgram/nova-3',
          category: 'stt',
          adapter: 'stt-deepgram',
          label: 'Deepgram Nova 3',
          capabilities: ['stt'],
          enabled: true,
          isPreset: false,
        },
      ])
      const service = createWorkersAIService(ctx)

      const turboRes = await service.transcribe({
        audio: audioBytes,
        language: 'zh',
        vad_filter: true,
        prompt: 'QFlareBot',
      })
      expect(run.mock.calls[0]![0]).toBe('@cf/openai/whisper-large-v3-turbo')
      expect(run.mock.calls[0]![1]).toEqual({
        audio: uint8ArrayToBase64(audioBytes),
        language: 'zh',
        vad_filter: true,
        initial_prompt: 'QFlareBot',
      })
      expect(turboRes.text).toBe('你好世界')
      expect(turboRes.language).toBe('zh')

      // Base whisper MUST NOT receive language / initial_prompt / vad_filter
      const baseRes = await service.transcribe({
        model: 'whisper',
        audio: audioBytes,
        language: 'en',
        prompt: 'ignored',
        vad_filter: true,
      })
      expect(run.mock.calls[1]![0]).toBe('@cf/openai/whisper')
      expect(run.mock.calls[1]![1]).toEqual({ audio: Array.from(audioBytes) })
      expect(baseRes.text).toBe('hello world')

      // Deepgram Nova 3 receives audio { body: ReadableStream, contentType }
      const novaRes = await service.transcribe({ model: 'nova-3', audio: audioBytes })
      expect(run.mock.calls[2]![0]).toBe('@cf/deepgram/nova-3')
      const novaAudio = run.mock.calls[2]![1]['audio'] as { body: ReadableStream; contentType: string }
      expect(novaAudio.contentType).toBe('audio/wav')
      expect(novaAudio.body).toBeInstanceOf(ReadableStream)
      expect(run.mock.calls[2]![1]['detect_language']).toBe(true)
      expect(novaRes.text).toBe('hello deepgram nova')
      expect(novaRes.language).toBe('en')
      expect(novaRes.word_count).toBe(3)

      // WebSocket-only @cf/deepgram/flux fails cleanly with unsupported
      await expect(
        service.transcribe({ model: '@cf/deepgram/flux', audio: audioBytes }),
      ).rejects.toMatchObject({ code: 'unsupported' })

      // Deepgram Nova 3 deletes inherited detect_language when language is explicitly set,
      // and returns { text: '' } cleanly on silent audio (empty channels / alternatives)
      const { ai: silentAi, run: silentRun } = mockAi(() => ({ results: { channels: [] } }))
      const silentCtx = await createSeededContext(silentAi, [
        {
          alias: 'nova-3',
          modelId: '@cf/deepgram/nova-3',
          category: 'stt',
          adapter: 'stt-deepgram',
          label: 'Deepgram Nova 3',
          capabilities: ['stt'],
          defaultParams: { detect_language: true },
          enabled: true,
          isPreset: false,
        },
      ])
      const silentSvc = createWorkersAIService(silentCtx)

      const silentRes = await silentSvc.transcribe({ model: 'nova-3', audio: audioBytes, language: 'zh' })
      expect(silentRun.mock.calls[0]![1]['language']).toBe('zh')
      expect(silentRun.mock.calls[0]![1]['detect_language']).toBeUndefined()
      expect(silentRes.text).toBe('')
    })
  })

  describe('TTS modality (Deepgram Aura 2 returnRawResponse & encoding/container mapping)', () => {
    it('enables returnRawResponse for Aura, maps encodings, and clears conflicting inherited containers', async () => {
      const rawPcmLookingLikeMp3 = new Uint8Array([0xff, 0xfb, 0x00, 0x01, 0x02, 0x03])
      const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])
      const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00])
      const aacBytes = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x01])
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x01])

      const { ai, run } = mockAi((model, input) => {
        if (model.includes('melotts')) return { audio: uint8ArrayToBase64(mp3Bytes) }
        if (input['container'] === 'wav') {
          return new Response(wavBytes, { status: 200, headers: { 'content-type': 'audio/wav' } })
        }
        if (input['container'] === 'none') {
          return new Response(rawPcmLookingLikeMp3, {
            status: 200,
            headers: { 'content-type': 'application/octet-stream' },
          })
        }
        if (input['container'] === 'ogg') {
          return new Response(oggBytes, { status: 200, headers: { 'content-type': 'audio/ogg' } })
        }
        if (input['encoding'] === 'aac') {
          return new Response(aacBytes, { status: 200, headers: { 'content-type': 'audio/aac' } })
        }
        return new Response(mp3Bytes, { status: 200, headers: { 'content-type': 'audio/mpeg' } })
      })
      const ctx = await createSeededContext(ai, [
        {
          alias: 'aura-wav-default',
          modelId: '@cf/deepgram/aura-2-en',
          category: 'tts',
          adapter: 'tts-aura',
          label: 'Aura WAV Default',
          capabilities: ['tts'],
          defaultParams: { speaker: 'luna', encoding: 'linear16', container: 'wav' },
          enabled: true,
          isPreset: false,
        },
        {
          alias: 'aura-ogg-default',
          modelId: '@cf/deepgram/aura-2-en',
          category: 'tts',
          adapter: 'tts-aura',
          label: 'Aura OGG Default',
          capabilities: ['tts'],
          defaultParams: { speaker: 'luna', encoding: 'opus', container: 'ogg' },
          enabled: true,
          isPreset: false,
        },
        {
          alias: 'custom-melo',
          modelId: '@cf/myshell-ai/melotts',
          category: 'tts',
          adapter: 'tts-melotts',
          label: 'MeloTTS',
          capabilities: ['tts'],
          enabled: true,
          isPreset: false,
        },
      ])
      const service = createWorkersAIService(ctx)

      const mp3Res = await service.speak({ text: 'Hello world', speaker: 'thalia' })
      expect(run.mock.calls[0]![0]).toBe('@cf/deepgram/aura-2-en')
      expect(run.mock.calls[0]![1]).toEqual({ text: 'Hello world', speaker: 'thalia', encoding: 'mp3' })
      expect(run.mock.calls[0]![2]?.returnRawResponse).toBe(true)
      expect(mp3Res.contentType).toBe('audio/mpeg')

      const wavRes = await service.speak({ text: 'Hi wav', encoding: 'wav' })
      expect(run.mock.calls[1]![1]).toEqual({
        text: 'Hi wav',
        speaker: 'luna',
        encoding: 'linear16',
        container: 'wav',
      })
      expect(wavRes.contentType).toBe('audio/wav')

      const pcmRes = await service.speak({ text: 'Hi pcm', encoding: 'pcm' })
      expect(run.mock.calls[2]![1]).toEqual({
        text: 'Hi pcm',
        speaker: 'luna',
        encoding: 'linear16',
        container: 'none',
      })
      expect(pcmRes.contentType).toBe('audio/pcm')

      const oggRes = await service.speak({ text: 'Hi ogg', encoding: 'ogg' })
      expect(run.mock.calls[3]![1]).toEqual({
        text: 'Hi ogg',
        speaker: 'luna',
        encoding: 'opus',
        container: 'ogg',
      })
      expect(oggRes.contentType).toBe('audio/ogg')

      const aacRes = await service.speak({ text: 'Hi aac', encoding: 'aac' })
      expect(run.mock.calls[4]![1]).toEqual({
        text: 'Hi aac',
        speaker: 'luna',
        encoding: 'aac',
      })
      expect(aacRes.contentType).toBe('audio/aac')

      // Inherited container 'wav' cleared when overriding encoding to 'opus'
      await service.speak({ model: 'aura-wav-default', text: 'Hi opus', encoding: 'opus' })
      expect(run.mock.calls[5]![1]).toEqual({ text: 'Hi opus', speaker: 'luna', encoding: 'opus' })

      // Inherited container 'ogg' cleared when overriding encoding to 'linear16'
      await service.speak({ model: 'aura-ogg-default', text: 'Hi linear16', encoding: 'linear16' })
      expect(run.mock.calls[6]![1]).toEqual({ text: 'Hi linear16', speaker: 'luna', encoding: 'linear16' })

      // Compatible inherited 'wav' preserved for 'mulaw'
      await service.speak({ model: 'aura-wav-default', text: 'Hi mulaw', encoding: 'mulaw' })
      expect(run.mock.calls[7]![1]).toEqual({
        text: 'Hi mulaw',
        speaker: 'luna',
        encoding: 'mulaw',
        container: 'wav',
      })

      // MeloTTS (JSON model) must NOT pass returnRawResponse: true
      await service.speak({ model: 'custom-melo', text: '你好' })
      expect(run.mock.calls[8]![2]?.returnRawResponse).toBeUndefined()

      await expect(service.speak({ text: 'bad', encoding: 'wma' })).rejects.toMatchObject({
        code: 'bad_request',
      })
    })
  })

  describe('live catalog discovery via ctx.ai.models()', () => {
    it('paginates ai.models(), maps tasks, detects flux-2 multi-capability, filters deprecated by default', async () => {
      const page1: AiModelsSearchObject[] = [
        {
          id: '1',
          source: 1,
          name: '@cf/google/gemma-4-26b-a4b-it',
          description: 'Multimodal MoE model',
          task: { id: 't1', name: 'Text Generation', description: '' },
          tags: ['Vision', 'Reasoning'],
          properties: [
            { property_id: 'function_calling', value: 'true' },
            { property_id: 'beta', value: 'false' },
          ],
        },
        {
          id: '2',
          source: 1,
          name: '@cf/black-forest-labs/flux-2-klein-9b',
          description: 'Fast image generation and editing',
          task: { id: 't2', name: 'Text-to-Image', description: '' },
          tags: [],
          properties: [],
        },
        {
          id: '3',
          source: 1,
          name: '@cf/myshell-ai/melotts',
          description: 'Retired TTS',
          task: { id: 't3', name: 'Text-to-Speech', description: '' },
          tags: [],
          properties: [{ property_id: 'planned_deprecation_date', value: '2025-01-01' }],
        },
        {
          id: '4',
          source: 1,
          name: '@cf/deepgram/aura-2-en',
          description: 'Deepgram Aura 2 English TTS',
          task: { id: 't3', name: 'Text-to-Speech', description: '' },
          tags: ['Beta'],
          properties: [{ property_id: 'beta', value: 'true' }],
        },
      ]

      const { ai, models } = mockAi(() => ({}), () => ({ result: page1 }))
      const ctx = await createSeededContext(ai)
      const service = createWorkersAIService(ctx)

      // Default filters out past-deprecated melotts
      const all = await service.discoverModels()
      expect(models).toHaveBeenCalledWith({ per_page: 100, page: 1, hide_experimental: false })
      expect(all.map((m) => m.modelId)).toEqual([
        '@cf/google/gemma-4-26b-a4b-it',
        '@cf/black-forest-labs/flux-2-klein-9b',
        '@cf/deepgram/aura-2-en',
      ])
      expect(all[0]!.capabilities).toEqual(expect.arrayContaining(['text', 'tools', 'vision', 'reasoning']))
      expect(all[0]!.suggestedAlias).toBe('gemma-4-26b-a4b-it')
      expect(ALIAS_PATTERN.test(all[0]!.suggestedAlias)).toBe(true)
      expect(all[1]!.category).toBe('image')
      expect(all[1]!.extraCategories).toEqual(['image-edit'])
      expect(all[1]!.recommendedAdapter).toBe('image-flux2')
      expect(all[1]!.suggestedAlias).toBe('flux-2-klein-9b')
      expect(all[1]!.configured).toBe(true)
      expect(all[2]!.beta).toBe(true)
      expect(all[2]!.configured).toBe(true)

      // Filtering by image-edit surfaces flux-2-klein-9b with edit-flux2 adapter and -edit suggestedAlias!
      const editModels = await service.discoverModels({ category: 'image-edit' })
      expect(editModels).toHaveLength(1)
      expect(editModels[0]!.modelId).toBe('@cf/black-forest-labs/flux-2-klein-9b')
      expect(editModels[0]!.category).toBe('image-edit')
      expect(editModels[0]!.recommendedAdapter).toBe('edit-flux2')
      expect(editModels[0]!.suggestedAlias).toBe('flux-2-klein-9b-edit')
      expect(editModels[0]!.configured).toBe(true)

      // Fresh empty config AND config.enabled === false still allow discoverModels, with configured: false
      const disabledEmptyCtx = createMockContext(plugin, { ai })
      const disabledEmptyCfg = createDefaultConfig()
      disabledEmptyCfg.enabled = false
      await saveConfig(disabledEmptyCtx, disabledEmptyCfg)
      const disabledDiscovered = await createWorkersAIService(disabledEmptyCtx).discoverModels()
      expect(disabledDiscovered).toHaveLength(3)
      expect(disabledDiscovered.every((item) => item.configured === false)).toBe(true)

      // includeDeprecated=true returns retired model flagged deprecated: true
      const withDep = await service.discoverModels({ includeDeprecated: true })
      const melo = withDep.find((m) => m.modelId === '@cf/myshell-ai/melotts')
      expect(melo?.deprecated).toBe(true)
      expect(melo?.deprecationDate).toBe('2025-01-01')

      // Multi-token whitespace search, structured properties JSON.stringify, gemma-4 reasoning detection,
      // long modelId suggestedAlias truncation, and @cf/deepgram/flux marked WebSocket-only unsupported
      const richRows = [
        {
          id: 'g4',
          source: 1,
          name: '@cf/google/gemma-4-26b-a4b-it',
          description: 'Gemma 4 MoE',
          task: { id: 't1', name: 'Text Generation', description: '' },
          tags: [],
          properties: [
            { property_id: 'price', value: [{ currency: 'USD', price: 0.011 }] },
          ],
        },
        {
          id: 'f2',
          source: 1,
          name: '@cf/black-forest-labs/flux-2-klein-9b',
          description: 'Fast image generator',
          task: { id: 't2', name: 'Text-to-Image', description: '' },
          tags: [],
          properties: [],
        },
        {
          id: 'long-flux2',
          source: 1,
          name: '@cf/black-forest-labs/flux-2-ultra-extremely-long-experimental-model-name-v99',
          description: 'Long name dual model',
          task: { id: 't2', name: 'Text-to-Image', description: '' },
          tags: [],
          properties: [],
        },
        {
          id: 'long-flux2-edit-ended',
          source: 1,
          name: '@cf/black-forest-labs/flux-2-ultra-extremely-long-experimental-model-edit',
          description: 'Long name already ending with -edit',
          task: { id: 't2', name: 'Text-to-Image', description: '' },
          tags: [],
          properties: [],
        },
        {
          id: 'dgf',
          source: 1,
          name: '@cf/deepgram/flux',
          description: 'Realtime WebSocket ASR',
          task: { id: 't3', name: 'Automatic Speech Recognition', description: '' },
          tags: [],
          properties: [],
        },
      ]
      const { ai: richAi } = mockAi(() => ({}), () => ({ result: richRows }))
      const richSvc = createWorkersAIService(createMockContext(plugin, { ai: richAi }))

      const allRich = await richSvc.discoverModels()
      const gemmaItem = allRich.find((m) => m.modelId === '@cf/google/gemma-4-26b-a4b-it')!
      expect(gemmaItem.capabilities).toContain('reasoning')
      expect(gemmaItem.properties['price']).toBe('[{"currency":"USD","price":0.011}]')
      expect(gemmaItem.properties['price']).not.toContain('[object Object]')

      const longEditItems = await richSvc.discoverModels({ category: 'image-edit' })
      const longEdit = longEditItems.find((m) => m.id === 'long-flux2')!
      expect(longEdit.suggestedAlias.endsWith('-edit')).toBe(true)
      expect(longEdit.suggestedAlias.length).toBeLessThanOrEqual(40)
      expect(ALIAS_PATTERN.test(longEdit.suggestedAlias)).toBe(true)

      const longAlreadyEdit = longEditItems.find((m) => m.id === 'long-flux2-edit-ended')!
      expect(longAlreadyEdit.suggestedAlias.endsWith('-edit')).toBe(true)
      expect(longAlreadyEdit.suggestedAlias.length).toBeLessThanOrEqual(40)
      expect(ALIAS_PATTERN.test(longAlreadyEdit.suggestedAlias)).toBe(true)

      // Direct deriveSuggestedAlias regression: >40-char model already ending with -edit preserves -edit within 40 chars
      const directLongEdit = deriveSuggestedAlias(
        '@cf/black-forest-labs/flux-2-ultra-extremely-long-experimental-model-edit',
        '-edit',
      )
      expect(directLongEdit.endsWith('-edit')).toBe(true)
      expect(directLongEdit.length).toBeLessThanOrEqual(40)
      expect(ALIAS_PATTERN.test(directLongEdit)).toBe(true)
      expect(directLongEdit).toBe('flux-2-ultra-extremely-long-experim-edit')

      // Exact 40-char model already ending with -edit stays intact
      const exact40 = deriveSuggestedAlias(`@cf/org/${'a'.repeat(35)}-edit`, '-edit')
      expect(exact40).toBe(`${'a'.repeat(35)}-edit`)
      expect(exact40.length).toBe(40)
      expect(ALIAS_PATTERN.test(exact40)).toBe(true)

      // 41-char model ending with -edit trims stem by 1 char and preserves -edit
      const len41 = deriveSuggestedAlias(`@cf/org/${'a'.repeat(36)}-edit`, '-edit')
      expect(len41).toBe(`${'a'.repeat(35)}-edit`)
      expect(len41.length).toBe(40)
      expect(ALIAS_PATTERN.test(len41)).toBe(true)

      // Trailing hyphens in trimmed stem are stripped before appending suffix
      const dashBoundary = deriveSuggestedAlias(`@cf/org/${'a'.repeat(34)}---extra-edit`, '-edit')
      expect(dashBoundary).toBe(`${'a'.repeat(34)}-edit`)
      expect(dashBoundary.length).toBeLessThanOrEqual(40)
      expect(ALIAS_PATTERN.test(dashBoundary)).toBe(true)

      const fluxWsItem = allRich.find((m) => m.modelId === '@cf/deepgram/flux')!
      expect(fluxWsItem.category).toBeUndefined()
      expect(fluxWsItem.recommendedAdapter).toBeUndefined()
      expect(fluxWsItem.properties['websocket_only']).toBe('true')
      expect(fluxWsItem.tags).toContain('websocket-only')

      // Excluded when filtering category === 'stt'
      const sttRich = await richSvc.discoverModels({ category: 'stt' })
      expect(sttRich.some((m) => m.modelId === '@cf/deepgram/flux')).toBe(false)

      // Multi-token search "flux klein" matches flux-2-klein-9b
      const multiSearch = await richSvc.discoverModels({ search: 'flux klein' })
      expect(multiSearch.map((m) => m.modelId)).toEqual(['@cf/black-forest-labs/flux-2-klein-9b'])

      // Pagination stops at 10 pages maximum even if every page returns 100 entries
      const pagedModels = vi.fn(async (params?: AiModelsSearchParams) => {
        const page = params?.page ?? 1
        return Array.from({ length: 100 }, (_, i) => ({
          id: `${page}-${i}`,
          source: 1,
          name: `@cf/test/model-p${page}-${i}`,
          description: 'Paged test model',
          task: { id: 't1', name: 'Text Generation', description: '' },
          tags: [],
          properties: [],
        }))
      })
      const pagedCtx = createMockContext(plugin, {
        ai: { run: vi.fn(), models: pagedModels } as unknown as Ai,
      })
      const pagedResult = await createWorkersAIService(pagedCtx).discoverModels()
      expect(pagedModels).toHaveBeenCalledTimes(10)
      expect(pagedResult).toHaveLength(1000)

      // Pagination stops early when a page returns fewer than 100 entries
      const earlyStopModels = vi.fn(async (params?: AiModelsSearchParams) => {
        const page = params?.page ?? 1
        const count = page === 1 ? 100 : 12
        return Array.from({ length: count }, (_, i) => ({
          id: `e-${page}-${i}`,
          source: 1,
          name: `@cf/test/early-p${page}-${i}`,
          description: 'Early stop test model',
          task: { id: 't1', name: 'Text Generation', description: '' },
          tags: [],
          properties: [],
        }))
      })
      const earlyCtx = createMockContext(plugin, {
        ai: { run: vi.fn(), models: earlyStopModels } as unknown as Ai,
      })
      const earlyResult = await createWorkersAIService(earlyCtx).discoverModels()
      expect(earlyStopModels).toHaveBeenCalledTimes(2)
      expect(earlyResult).toHaveLength(112)
    })

    it('throws unbound or unsupported cleanly when ctx.ai or ai.models() is unavailable', async () => {
      const unboundSvc = createWorkersAIService(createMockContext(plugin))
      await expect(unboundSvc.discoverModels()).rejects.toMatchObject({ code: 'unbound' })

      const { ai } = mockAi(() => ({}))
      const noModelsSvc = createWorkersAIService(createMockContext(plugin, { ai }))
      await expect(noModelsSvc.discoverModels()).rejects.toMatchObject({ code: 'unsupported' })
    })
  })

  describe('embedding, raw, ping, shared deadline & AbortSignal', () => {
    it('computes embeddings and reports dimensions', async () => {
      const { ai, run } = mockAi(() => ({
        shape: [2, 3],
        data: [
          [0.1, 0.2, 0.3],
          [0.4, 0.5, 0.6],
        ],
      }))
      const ctx = await createSeededContext(ai)
      const service = createWorkersAIService(ctx)

      const res = await service.embed({ text: ['hello', 'world'] })
      expect(run.mock.calls[0]![0]).toBe('@cf/baai/bge-m3')
      expect(res.dimensions).toBe(3)
      expect(res.vectors).toHaveLength(2)
    })

    it('supports raw() escape hatch, gates unregistered models on allowArbitraryModels, and passes AbortSignal', async () => {
      const { ai, run } = mockAi(() => ({ translated_text: '你好' }))
      const ctx = await createSeededContext(ai)
      const service = createWorkersAIService(ctx)

      const res = await service.raw('@cf/meta/m2m100-1.2b', { text: 'hello', target_lang: 'zh' })
      expect(res).toEqual({ translated_text: '你好' })
      expect(run).toHaveBeenCalledWith(
        '@cf/meta/m2m100-1.2b',
        { text: 'hello', target_lang: 'zh' },
        { signal: expect.any(AbortSignal) },
      )

      await expect(service.raw('gpt-4o', {})).rejects.toMatchObject({ code: 'bad_request' })

      // When allowArbitraryModels is false: unregistered models are blocked with 'disabled',
      // while enabled models in config remain callable via raw()
      await saveConfig(ctx, buildSeededConfig([], { allowArbitraryModels: false }))

      await expect(service.raw('@cf/meta/m2m100-1.2b', { text: 'hello' })).rejects.toMatchObject({
        code: 'disabled',
        message: '已关闭透传未登记模型，请在管理页启用该模型或开启透传开关',
      })
      // Model not enabled in KV is blocked
      await expect(service.raw('@cf/qwen/qwen3-30b-a3b-fp8', { messages: [] })).rejects.toMatchObject({
        code: 'disabled',
      })
      // Registered and enabled model succeeds
      const allowedRaw = await service.raw('@cf/meta/llama-3.3-70b-instruct-fp8-fast', { prompt: 'hi' })
      expect(allowedRaw).toEqual({ translated_text: '你好' })
    })

    it('aborts shared AbortSignal on timeout and enforces timeout across ReadableStream consumption', async () => {
      // 1) ai.run hang triggers AbortSignal
      let capturedSignal: AbortSignal | undefined
      const slowAi = mockAi((_m, _i, opts) => {
        capturedSignal = opts?.signal
        return new Promise((resolve) => {
          setTimeout(() => resolve({ response: 'late' }), 3000)
        })
      }).ai
      const slowCtx = await createSeededContext(slowAi)
      await expect(
        createWorkersAIService(slowCtx).chat({
          messages: [{ role: 'user', content: 'hi' }],
          timeout_ms: 1000,
        }),
      ).rejects.toMatchObject({ code: 'timeout' })
      expect(capturedSignal?.aborted).toBe(true)

      // 2) Stalled ReadableStream output from ai.run is aborted by shared timeout!
      const streamCancelled = vi.fn(async () => {})
      const stalledStreamAi = mockAi(
        () =>
          new ReadableStream<Uint8Array>({
            start() {
              // never finishes
            },
            cancel: streamCancelled,
          }),
      ).ai
      const streamCtx = await createSeededContext(stalledStreamAi)
      await expect(
        createWorkersAIService(streamCtx).speak({
          text: 'stream hang test',
          timeout_ms: 1000,
        }),
      ).rejects.toMatchObject({ code: 'timeout' })
      expect(streamCancelled).toHaveBeenCalled()

      // 3) editImage shares ONE deadline across image URL fetch and ai.run (never multiplies timeout)
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const slowFetch = vi.fn<typeof fetch>(async () => {
        await new Promise((r) => setTimeout(r, 650))
        return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      })
      const slowRunAfterFetch = mockAi(async () => {
        await new Promise((r) => setTimeout(r, 650))
        return { image: uint8ArrayToBase64(pngBytes) }
      }).ai
      const sharedBudgetCtx = await createSeededContext(slowRunAfterFetch)
      const started = Date.now()
      await expect(
        createWorkersAIService(sharedBudgetCtx, { fetchImpl: slowFetch }).editImage({
          prompt: 'edit with shared deadline',
          image: { url: 'https://cdn.example.com/slow-img.png' },
          timeout_ms: 1000,
        }),
      ).rejects.toMatchObject({ code: 'timeout' })
      expect(Date.now() - started).toBeLessThan(1250)
    })

    it('returns proper error codes for unbound, disabled, unknown_model, upstream', async () => {
      const unboundCtx = createMockContext(plugin)
      const unboundSvc = createWorkersAIService(unboundCtx)
      await expect(unboundSvc.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toMatchObject({
        code: 'unbound',
      })
      const unboundPing = await unboundSvc.ping()
      expect(unboundPing.ok).toBe(false)
      expect(unboundPing.code).toBe('unbound')

      const { ai } = mockAi(() => ({ response: 'ok' }))
      // Fresh empty install returns 0 enabled models and throws unknown_model when no model is passed,
      // while direct @cf/... pass-through still works when allowArbitraryModels is true
      const freshCtx = createMockContext(plugin, { ai })
      const freshSvc = createWorkersAIService(freshCtx)
      expect(await freshSvc.listModels()).toEqual([])
      expect((await freshSvc.status()).totalEnabled).toBe(0)
      await expect(freshSvc.resolve('chat')).rejects.toMatchObject({ code: 'unknown_model' })
      const passThrough = await freshSvc.resolve('chat', '@cf/meta/llama-3.3-70b-instruct-fp8-fast')
      expect(passThrough.modelId).toBe('@cf/meta/llama-3.3-70b-instruct-fp8-fast')
      expect(passThrough.isPreset).toBe(false)

      const disabledCtx = await createSeededContext(ai, [], { enabled: false, allowArbitraryModels: false })
      const disabledSvc = createWorkersAIService(disabledCtx)
      await expect(disabledSvc.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toMatchObject({
        code: 'disabled',
      })

      await saveConfig(disabledCtx, buildSeededConfig([], { enabled: true, allowArbitraryModels: false }))
      await expect(disabledSvc.resolve('chat', '@cf/meta/llama-3.2-1b-instruct')).rejects.toMatchObject({
        code: 'unknown_model',
      })
      await expect(disabledSvc.resolve('image', 'llama-3.3-70b')).rejects.toMatchObject({
        code: 'unknown_model',
      })

      const failingAi = mockAi(() => {
        throw new Error('upstream 500')
      }).ai
      const failCtx = await createSeededContext(failingAi)
      await expect(
        createWorkersAIService(failCtx).chat({ messages: [{ role: 'user', content: 'hi' }] }),
      ).rejects.toMatchObject({ code: 'upstream' })
    })

    it('supports ping across categories and disables thinking for gemma-4-26b', async () => {
      const { ai, run } = mockAi((model) => {
        if (model.includes('bge')) return { data: [[0.1, 0.2]] }
        return { response: 'OK' }
      })
      const ctx = await createSeededContext(ai)
      const svc = createWorkersAIService(ctx)

      const chatPing = await svc.ping()
      expect(chatPing.ok).toBe(true)
      expect(run.mock.calls[0]![1]['chat_template_kwargs']).toBeUndefined()

      const gemmaPing = await svc.ping({ category: 'chat', model: 'gemma-4-26b' })
      expect(gemmaPing.ok).toBe(true)
      expect(gemmaPing.model).toBe('@cf/google/gemma-4-26b-a4b-it')
      expect(run.mock.calls[1]![1]['chat_template_kwargs']).toEqual({ enable_thinking: false })
      expect(run.mock.calls[1]![1]['max_tokens']).toBe(64)
      expect(chatPing.detail).toBe('OK')

      const embPing = await svc.ping({ category: 'embedding' })
      expect(embPing.ok).toBe(true)
      expect(embPing.detail).toContain('2 维向量')
    })
  })
})

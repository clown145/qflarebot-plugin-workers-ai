import { describe, expect, it, vi } from 'vitest'
import { createMockContext } from '@qqbot/sdk/testing'
import { uint8ArrayToBase64 } from './binary.js'
import { createDefaultConfig, saveConfig } from './config.js'
import { WorkersAIError } from './contract.js'
import plugin from './index.js'
import { createWorkersAIService } from './service.js'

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
      const ctx = createMockContext(plugin, { ai })
      const service = createWorkersAIService(ctx)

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
            parameters: { type: 'object', properties: { city: { type: 'string' } } },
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
            parameters: { type: 'object', properties: { city: { type: 'string' } } },
          },
        },
      ])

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
      const ctx = createMockContext(plugin, { ai })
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
      const ctx = createMockContext(plugin, { ai })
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
          messages: [{ role: 'user', content: [{ type: 'audio', data: 'AQID' }] }],
        }),
      ).rejects.toMatchObject({ code: 'unsupported' })
    })
  })

  describe('image generation modality', () => {
    it('strictly limits FLUX.1 schnell payload to prompt and steps clamped to [1, 8]', async () => {
      const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
      const b64 = uint8ArrayToBase64(jpegBytes)
      const { ai, run } = mockAi(() => ({ image: b64 }))
      const ctx = createMockContext(plugin, { ai })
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

      const [model, input] = run.mock.calls[0]!
      expect(model).toBe('@cf/black-forest-labs/flux-1-schnell')
      expect(input).toEqual({ prompt: 'a glowing lantern', steps: 8 })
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
      const ctx = createMockContext(plugin, { ai })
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

    it('clamps num_steps to [1, 20] on Leonardo / SDXL adapter', async () => {
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])
      const { ai, run } = mockAi(
        () =>
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(pngBytes)
              c.close()
            },
          }),
      )
      const ctx = createMockContext(plugin, { ai })
      const cfg = createDefaultConfig()
      cfg.models.find((m) => m.alias === 'phoenix-1.0')!.enabled = true
      await saveConfig(ctx, cfg)
      const service = createWorkersAIService(ctx)

      const res = await service.generateImage({
        model: 'phoenix-1.0',
        prompt: 'mountain sunrise',
        negative_prompt: 'blurry',
        steps: 50, // must clamp to 20
        guidance: 3.5,
      })

      const [model, input] = run.mock.calls[0]!
      expect(model).toBe('@cf/leonardo/phoenix-1.0')
      expect(input).toEqual({
        prompt: 'mountain sunrise',
        negative_prompt: 'blurry',
        num_steps: 20,
        guidance: 3.5,
      })
      expect(res.contentType).toBe('image/png')
      expect(res.byteSize).toBe(pngBytes.byteLength)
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
      const ctx = createMockContext(plugin, { ai })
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
      const ctx = createMockContext(plugin, { ai })
      const cfg = createDefaultConfig()
      cfg.models.find((m) => m.alias === 'flux-2-dev-edit')!.enabled = true
      await saveConfig(ctx, cfg)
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
      const ctx = createMockContext(plugin, { ai })
      const cfg = createDefaultConfig()
      cfg.models.find((m) => m.alias === 'whisper')!.enabled = true
      cfg.models.find((m) => m.alias === 'nova-3')!.enabled = true
      await saveConfig(ctx, cfg)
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
    })
  })

  describe('TTS modality (Deepgram Aura 2 encoding/container mapping)', () => {
    it('uses aura-2-en by default and maps wav, pcm, ogg, aac, mp3 encodings and fallback MIMEs accurately', async () => {
      const rawPcmLookingLikeMp3 = new Uint8Array([0xff, 0xfb, 0x00, 0x01, 0x02, 0x03])
      const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])
      const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00])
      const aacBytes = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x01])
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x01])

      const { ai, run } = mockAi((_model, input) => {
        if (input['container'] === 'wav') return wavBytes
        if (input['container'] === 'none') return rawPcmLookingLikeMp3
        if (input['container'] === 'ogg') return oggBytes
        if (input['encoding'] === 'aac') return aacBytes
        return new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(mp3Bytes)
            c.close()
          },
        })
      })
      const ctx = createMockContext(plugin, { ai })
      const service = createWorkersAIService(ctx)

      const mp3Res = await service.speak({ text: 'Hello world', speaker: 'thalia' })
      expect(run.mock.calls[0]![0]).toBe('@cf/deepgram/aura-2-en')
      expect(run.mock.calls[0]![1]).toEqual({ text: 'Hello world', speaker: 'thalia', encoding: 'mp3' })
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
      const ctx = createMockContext(plugin, { ai })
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
      expect(all[1]!.category).toBe('image')
      expect(all[1]!.extraCategories).toEqual(['image-edit'])
      expect(all[1]!.recommendedAdapter).toBe('image-flux2')
      expect(all[2]!.beta).toBe(true)
      expect(all[2]!.configured).toBe(true)

      // Filtering by image-edit surfaces flux-2-klein-9b with edit-flux2 adapter!
      const editModels = await service.discoverModels({ category: 'image-edit' })
      expect(editModels).toHaveLength(1)
      expect(editModels[0]!.modelId).toBe('@cf/black-forest-labs/flux-2-klein-9b')
      expect(editModels[0]!.category).toBe('image-edit')
      expect(editModels[0]!.recommendedAdapter).toBe('edit-flux2')

      // includeDeprecated=true returns retired model flagged deprecated: true
      const withDep = await service.discoverModels({ includeDeprecated: true })
      const melo = withDep.find((m) => m.modelId === '@cf/myshell-ai/melotts')
      expect(melo?.deprecated).toBe(true)
      expect(melo?.deprecationDate).toBe('2025-01-01')

      // Pagination stops at 3 pages maximum even if every page returns 100 entries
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
      expect(pagedModels).toHaveBeenCalledTimes(3)
      expect(pagedResult).toHaveLength(300)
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
      const ctx = createMockContext(plugin, { ai })
      const service = createWorkersAIService(ctx)

      const res = await service.embed({ text: ['hello', 'world'] })
      expect(run.mock.calls[0]![0]).toBe('@cf/baai/bge-m3')
      expect(res.dimensions).toBe(3)
      expect(res.vectors).toHaveLength(2)
    })

    it('supports raw() escape hatch and passes AbortSignal', async () => {
      const { ai, run } = mockAi(() => ({ translated_text: '你好' }))
      const ctx = createMockContext(plugin, { ai })
      const service = createWorkersAIService(ctx)

      const res = await service.raw('@cf/meta/m2m100-1.2b', { text: 'hello', target_lang: 'zh' })
      expect(res).toEqual({ translated_text: '你好' })
      expect(run).toHaveBeenCalledWith(
        '@cf/meta/m2m100-1.2b',
        { text: 'hello', target_lang: 'zh' },
        { signal: expect.any(AbortSignal) },
      )

      await expect(service.raw('gpt-4o', {})).rejects.toMatchObject({ code: 'bad_request' })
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
      const slowCtx = createMockContext(plugin, { ai: slowAi })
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
      const streamCtx = createMockContext(plugin, { ai: stalledStreamAi })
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
      const sharedBudgetCtx = createMockContext(plugin, { ai: slowRunAfterFetch })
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
      const disabledCtx = createMockContext(plugin, { ai })
      const cfg = createDefaultConfig()
      cfg.enabled = false
      cfg.allowArbitraryModels = false
      await saveConfig(disabledCtx, cfg)
      const disabledSvc = createWorkersAIService(disabledCtx)
      await expect(disabledSvc.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toMatchObject({
        code: 'disabled',
      })

      cfg.enabled = true
      await saveConfig(disabledCtx, cfg)
      await expect(disabledSvc.resolve('chat', '@cf/meta/llama-3.2-1b-instruct')).rejects.toMatchObject({
        code: 'unknown_model',
      })
      await expect(disabledSvc.resolve('image', 'llama-3.3-70b')).rejects.toMatchObject({
        code: 'unknown_model',
      })

      const failingAi = mockAi(() => {
        throw new Error('upstream 500')
      }).ai
      const failCtx = createMockContext(plugin, { ai: failingAi })
      await expect(
        createWorkersAIService(failCtx).chat({ messages: [{ role: 'user', content: 'hi' }] }),
      ).rejects.toMatchObject({ code: 'upstream' })
    })

    it('supports ping across categories', async () => {
      const { ai } = mockAi((model) => {
        if (model.includes('bge')) return { data: [[0.1, 0.2]] }
        return { response: 'OK' }
      })
      const ctx = createMockContext(plugin, { ai })
      const svc = createWorkersAIService(ctx)

      const chatPing = await svc.ping()
      expect(chatPing.ok).toBe(true)
      expect(chatPing.detail).toBe('OK')

      const embPing = await svc.ping({ category: 'embedding' })
      expect(embPing.ok).toBe(true)
      expect(embPing.detail).toContain('2 维向量')
    })
  })
})

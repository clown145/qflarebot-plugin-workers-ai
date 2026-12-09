import { describe, expect, it, vi } from 'vitest'
import { createMockContext } from '@qqbot/sdk/testing'
import { uint8ArrayToBase64 } from './binary.js'
import { createDefaultConfig, saveConfig } from './config.js'
import { WorkersAIError } from './contract.js'
import plugin from './index.js'
import { createWorkersAIService } from './service.js'

function mockAi(runImpl: (model: string, input: Record<string, unknown>) => unknown | Promise<unknown>) {
  const run = vi.fn(async (model: string, input: Record<string, unknown>) => runImpl(model, input))
  return {
    ai: { run } as unknown as Ai,
    run,
  }
}

describe('WorkersAIService', () => {
  describe('chat modality', () => {
    it('normalizes legacy Workers AI response with legacy tool calls and usage', async () => {
      const { ai, run } = mockAi(() => ({
        response: '正在查天气',
        tool_calls: [{ name: 'get_weather', arguments: { city: 'Shanghai' } }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }))
      const ctx = createMockContext(plugin, { ai })
      const service = createWorkersAIService(ctx)

      const res = await service.chat({
        messages: [{ role: 'user', content: '上海天气怎么样？' }],
        tools: [
          {
            name: 'get_weather',
            description: '查询城市天气',
            parameters: { type: 'object', properties: { city: { type: 'string' } } },
          },
        ],
        tool_choice: { name: 'get_weather' },
        temperature: 0.2,
        json: true,
      })

      expect(run).toHaveBeenCalledTimes(1)
      const [model, input] = run.mock.calls[0]!
      expect(model).toBe('@cf/meta/llama-3.3-70b-instruct-fp8-fast')
      expect(input['response_format']).toEqual({ type: 'json_object' })
      expect(input['tool_choice']).toEqual({ type: 'function', function: { name: 'get_weather' } })
      expect(input['tools']).toEqual([
        {
          type: 'function',
          function: {
            name: 'get_weather',
            description: '查询城市天气',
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

    it('normalizes OpenAI-compatible response with reasoning_content and OpenAI tool_calls', async () => {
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
        model: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
        messages: [
          { role: 'user', content: [{ type: 'text', text: '6 乘以 7 等于多少？' }] },
        ],
      })

      expect(res.text).toBe('答案是 42')
      expect(res.reasoning).toBe('先算 6 * 7 = 42')
      expect(res.finish_reason).toBe('tool_calls')
      expect(res.tool_calls).toEqual([{ id: 'tc_99', name: 'record', arguments: '{"value":42}' }])
      expect(res.usage).toEqual({ input_tokens: 30, output_tokens: 15, total_tokens: 45 })
    })

    it('supports image multimodal parts and rejects unsupported audio/file parts', async () => {
      const { ai, run } = mockAi(() => ({ response: '这是一只猫' }))
      const ctx = createMockContext(plugin, { ai })
      const service = createWorkersAIService(ctx)

      const res = await service.chat({
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: '图里是什么？' },
              { type: 'image', data: 'AQID', media_type: 'image/jpeg' },
            ],
          },
        ],
      })
      expect(res.text).toBe('这是一只猫')
      const sentMsgs = run.mock.calls[0]![1]['messages'] as Array<Record<string, unknown>>
      expect(sentMsgs[0]!['content']).toEqual([
        { type: 'text', text: '图里是什么？' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQID' } },
      ])

      await expect(
        service.chat({
          messages: [{ role: 'user', content: [{ type: 'audio', data: 'AQID' }] }],
        }),
      ).rejects.toMatchObject({ code: 'unsupported' })
    })
  })

  describe('image generation modality', () => {
    it('adapts Flux JSON base64 response with steps parameter', async () => {
      const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
      const b64 = uint8ArrayToBase64(jpegBytes)
      const { ai, run } = mockAi(() => ({ image: b64 }))
      const ctx = createMockContext(plugin, { ai })
      const service = createWorkersAIService(ctx)

      const res = await service.generateImage({
        prompt: 'a glowing lantern',
        steps: 6,
        width: 512,
        height: 512,
        seed: 7,
      })

      const [model, input] = run.mock.calls[0]!
      expect(model).toBe('@cf/black-forest-labs/flux-1-schnell')
      expect(input).toEqual({ prompt: 'a glowing lantern', steps: 6, width: 512, height: 512, seed: 7 })
      expect(res.base64).toBe(b64)
      expect(res.contentType).toBe('image/jpeg')
      expect(res.byteSize).toBe(jpegBytes.byteLength)
    })

    it('adapts SDXL binary ReadableStream response with num_steps and guidance', async () => {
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
      const service = createWorkersAIService(ctx)

      const res = await service.generateImage({
        model: 'sdxl-lightning',
        prompt: 'mountain sunrise',
        negative_prompt: 'blurry',
        steps: 4,
        guidance: 7.5,
      })

      const [model, input] = run.mock.calls[0]!
      expect(model).toBe('@cf/bytedance/stable-diffusion-xl-lightning')
      expect(input).toEqual({
        prompt: 'mountain sunrise',
        negative_prompt: 'blurry',
        num_steps: 4,
        guidance: 7.5,
      })
      expect(res.contentType).toBe('image/png')
      expect(res.byteSize).toBe(pngBytes.byteLength)
    })
  })

  describe('image edit & inpainting modality', () => {
    it('adapts img2img byte array input and rejects SSRF URLs', async () => {
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const { ai, run } = mockAi(() => pngBytes)
      const ctx = createMockContext(plugin, { ai })
      const service = createWorkersAIService(ctx)

      const res = await service.editImage({
        prompt: 'turn into oil painting',
        image: new Uint8Array([1, 2, 3, 4]),
        strength: 0.6,
        steps: 15,
      })

      const [model, input] = run.mock.calls[0]!
      expect(model).toBe('@cf/runwayml/stable-diffusion-v1-5-img2img')
      expect(input['image']).toEqual([1, 2, 3, 4])
      expect(input['strength']).toBe(0.6)
      expect(input['num_steps']).toBe(15)
      expect(res.contentType).toBe('image/png')

      await expect(
        service.editImage({
          prompt: 'edit',
          image: { url: 'http://127.0.0.1/internal.png' },
        }),
      ).rejects.toMatchObject({ code: 'ssrf_blocked' })
    })

    it('requires mask for inpainting adapter and sends image + mask arrays', async () => {
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const { ai, run } = mockAi(() => pngBytes)
      const ctx = createMockContext(plugin, { ai })
      const cfg = createDefaultConfig()
      const inpaint = cfg.models.find((m) => m.alias === 'sd-inpainting')!
      inpaint.enabled = true
      await saveConfig(ctx, cfg)

      const service = createWorkersAIService(ctx)

      await expect(
        service.editImage({
          model: 'sd-inpainting',
          prompt: 'add sunglasses',
          image: new Uint8Array([1, 2, 3]),
        }),
      ).rejects.toMatchObject({ code: 'bad_request' })

      const res = await service.editImage({
        model: 'sd-inpainting',
        prompt: 'add sunglasses',
        image: new Uint8Array([1, 2, 3]),
        mask: new Uint8Array([255, 0, 255]),
      })

      const [model, input] = run.mock.calls[0]!
      expect(model).toBe('@cf/runwayml/stable-diffusion-v1-5-inpainting')
      expect(input['image']).toEqual([1, 2, 3])
      expect(input['mask']).toEqual([255, 0, 255])
      expect(res.byteSize).toBe(pngBytes.byteLength)
    })
  })

  describe('STT modality', () => {
    it('sends base64 audio to whisper-large-v3-turbo and byte array to whisper', async () => {
      const audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01, 0x02])
      const { ai, run } = mockAi((model) => {
        if (model.includes('turbo')) {
          return {
            text: '你好世界',
            transcription_info: { language: 'zh' },
            segments: [{ id: 0, start: 0, end: 1.5, text: '你好世界' }],
          }
        }
        return { text: 'hello world', word_count: 2 }
      })
      const ctx = createMockContext(plugin, { ai })
      const cfg = createDefaultConfig()
      cfg.models.find((m) => m.alias === 'whisper')!.enabled = true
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
      expect(turboRes.segments).toEqual([{ id: 0, start: 0, end: 1.5, text: '你好世界' }])

      const baseRes = await service.transcribe({ model: 'whisper', audio: audioBytes })
      expect(run.mock.calls[1]![0]).toBe('@cf/openai/whisper')
      expect(run.mock.calls[1]![1]['audio']).toEqual(Array.from(audioBytes))
      expect(baseRes.text).toBe('hello world')
      expect(baseRes.word_count).toBe(2)
    })
  })

  describe('TTS modality', () => {
    it('adapts MeloTTS JSON audio and Deepgram Aura binary stream', async () => {
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x01])
      const { ai, run } = mockAi((model) => {
        if (model.includes('melotts')) return { audio: uint8ArrayToBase64(mp3Bytes) }
        return new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(mp3Bytes)
            c.close()
          },
        })
      })
      const ctx = createMockContext(plugin, { ai })
      const cfg = createDefaultConfig()
      cfg.models.find((m) => m.alias === 'aura-1')!.enabled = true
      await saveConfig(ctx, cfg)
      const service = createWorkersAIService(ctx)

      const meloRes = await service.speak({ text: '测试中文语音', lang: 'zh' })
      expect(run.mock.calls[0]![0]).toBe('@cf/myshell-ai/melotts')
      expect(run.mock.calls[0]![1]).toEqual({ prompt: '测试中文语音', lang: 'zh' })
      expect(meloRes.contentType).toBe('audio/mpeg')
      expect(meloRes.byteSize).toBe(mp3Bytes.byteLength)

      const auraRes = await service.speak({ model: 'aura-1', text: 'Hello there', speaker: 'orion', encoding: 'mp3' })
      expect(run.mock.calls[1]![0]).toBe('@cf/deepgram/aura-1')
      expect(run.mock.calls[1]![1]).toEqual({ text: 'Hello there', speaker: 'orion', encoding: 'mp3' })
      expect(auraRes.contentType).toBe('audio/mpeg')
      expect(auraRes.byteSize).toBe(mp3Bytes.byteLength)
    })
  })

  describe('embedding, raw, ping & error handling', () => {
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

    it('supports raw() escape hatch and validates model ID prefix', async () => {
      const { ai, run } = mockAi(() => ({ translated_text: '你好' }))
      const ctx = createMockContext(plugin, { ai })
      const service = createWorkersAIService(ctx)

      const res = await service.raw('@cf/meta/m2m100-1.2b', { text: 'hello', target_lang: 'zh' })
      expect(res).toEqual({ translated_text: '你好' })
      expect(run).toHaveBeenCalledWith('@cf/meta/m2m100-1.2b', { text: 'hello', target_lang: 'zh' })

      await expect(service.raw('gpt-4o', {})).rejects.toMatchObject({ code: 'bad_request' })
    })

    it('returns proper error codes for unbound, disabled, unknown_model, upstream, timeout', async () => {
      // unbound
      const unboundCtx = createMockContext(plugin)
      const unboundSvc = createWorkersAIService(unboundCtx)
      await expect(unboundSvc.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toMatchObject({
        code: 'unbound',
      })
      const unboundPing = await unboundSvc.ping()
      expect(unboundPing.ok).toBe(false)
      expect(unboundPing.code).toBe('unbound')

      // disabled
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

      // unknown_model when arbitrary pass-through disabled
      cfg.enabled = true
      await saveConfig(disabledCtx, cfg)
      await expect(disabledSvc.resolve('chat', '@cf/meta/llama-3.2-1b-instruct')).rejects.toMatchObject({
        code: 'unknown_model',
      })
      // category mismatch
      await expect(disabledSvc.resolve('image', 'llama-3.3-70b')).rejects.toMatchObject({
        code: 'unknown_model',
      })

      // upstream failure
      const failingAi = mockAi(() => {
        throw new Error('upstream 500')
      }).ai
      const failCtx = createMockContext(plugin, { ai: failingAi })
      await expect(
        createWorkersAIService(failCtx).chat({ messages: [{ role: 'user', content: 'hi' }] }),
      ).rejects.toMatchObject({ code: 'upstream' })

      // timeout
      const slowAi = mockAi(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ response: 'late' }), 2000)
          }),
      ).ai
      const slowCtx = createMockContext(plugin, { ai: slowAi })
      try {
        await createWorkersAIService(slowCtx).chat({
          messages: [{ role: 'user', content: 'hi' }],
          timeout_ms: 1000,
        })
        expect.fail('expected timeout')
      } catch (err) {
        expect(err).toBeInstanceOf(WorkersAIError)
        expect((err as WorkersAIError).code).toBe('timeout')
      }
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

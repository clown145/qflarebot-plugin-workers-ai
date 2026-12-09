import { describe, expect, it, vi } from 'vitest'
import {
  assertSafeHttpsUrl,
  base64ToUint8Array,
  fetchBinaryUrl,
  isBlockedHostname,
  normalizeBinaryOutput,
  resolveBinaryInput,
  sniffMimeType,
  uint8ArrayToBase64,
} from './binary.js'
import { WorkersAIError } from './contract.js'

describe('binary & base64 utilities', () => {
  it('encodes and decodes large Uint8Array (> 128 KiB) without stack overflow', () => {
    const size = 200_000
    const src = new Uint8Array(size)
    for (let i = 0; i < size; i += 1) src[i] = i % 251
    const b64 = uint8ArrayToBase64(src)
    const back = base64ToUint8Array(b64)
    expect(back.byteLength).toBe(size)
    expect(back[0]).toBe(src[0])
    expect(back[size - 1]).toBe(src[size - 1])
  })

  it('handles data URI prefixes when decoding base64', () => {
    const raw = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const dataUri = `data:image/png;base64,${uint8ArrayToBase64(raw)}`
    const decoded = base64ToUint8Array(dataUri)
    expect(Array.from(decoded)).toEqual(Array.from(raw))
  })

  it('sniffs PNG, JPEG, WEBP, GIF, MP3, WAV, OGG, FLAC MIME types', () => {
    expect(sniffMimeType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(sniffMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffMimeType(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBe('image/gif')
    expect(
      sniffMimeType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    ).toBe('image/webp')
    expect(
      sniffMimeType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])),
    ).toBe('audio/wav')
    expect(sniffMimeType(new Uint8Array([0x49, 0x44, 0x33, 0x04]))).toBe('audio/mpeg')
    expect(sniffMimeType(new Uint8Array([0x4f, 0x67, 0x67, 0x53]))).toBe('audio/ogg')
    expect(sniffMimeType(new Uint8Array([0x66, 0x4c, 0x61, 0x43]))).toBe('audio/flac')
    expect(sniffMimeType(new Uint8Array([1, 2, 3]), 'image/png')).toBe('image/png')
  })

  it('normalizes ReadableStream output and enforces maxBytes cap', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(png.subarray(0, 4))
        controller.enqueue(png.subarray(4))
        controller.close()
      },
    })
    const res = await normalizeBinaryOutput(stream, { jsonFields: ['image'], fallbackMime: 'image/jpeg' })
    expect(res.contentType).toBe('image/png')
    expect(res.byteSize).toBe(png.byteLength)
    expect(Array.from(base64ToUint8Array(res.base64))).toEqual(Array.from(png))

    const hugeStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024))
        controller.close()
      },
    })
    await expect(
      normalizeBinaryOutput(hugeStream, { jsonFields: ['image'], fallbackMime: 'image/png', maxBytes: 512 }),
    ).rejects.toMatchObject({ code: 'bad_response' })
  })
})

describe('SSRF protection on URL media inputs', () => {
  it('blocks non-HTTPS schemes, credentials, loopback, private IPv4/IPv6, and cloud metadata hosts', () => {
    const blockedUrls = [
      'http://example.com/a.png',
      'file:///etc/passwd',
      'https://user:pass@example.com/a.png',
      'https://localhost/a.png',
      'https://localhost./a.png',
      'https://foo.localhost/a.png',
      'https://127.0.0.1/a.png',
      'https://10.0.0.1/a.png',
      'https://172.16.0.1/a.png',
      'https://192.168.1.10/a.png',
      'https://169.254.169.254/latest/meta-data/',
      'https://0.0.0.0/a.png',
      'https://[::1]/a.png',
      'https://[::]/a.png',
      'https://[::ffff:127.0.0.1]/a.png',
      'https://[::ffff:169.254.169.254]/a.png',
      'https://[fd00::1]/a.png',
      'https://[fe80::1]/a.png',
    ]

    for (const url of blockedUrls) {
      expect(() => assertSafeHttpsUrl(url), url).toThrow(WorkersAIError)
      try {
        assertSafeHttpsUrl(url)
      } catch (err) {
        expect((err as WorkersAIError).code).toBe('ssrf_blocked')
      }
    }

    expect(isBlockedHostname('example.com')).toBe(false)
    expect(assertSafeHttpsUrl('https://cdn.example.com/img.png').hostname).toBe('cdn.example.com')
  })

  it('re-validates redirect targets and blocks redirects to private hosts', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'https://169.254.169.254/secret' },
      }),
    )

    await expect(
      fetchBinaryUrl('https://cdn.example.com/redirect.png', { timeoutMs: 5000, fetchImpl: mockFetch }),
    ).rejects.toMatchObject({ code: 'ssrf_blocked' })
  })

  it('fetches safe HTTPS URLs cleanly and follows safe redirects', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://img.example.com/final.png' } }))
      .mockResolvedValueOnce(new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }))

    const resolved = await resolveBinaryInput(
      { url: 'https://cdn.example.com/start.png' },
      { timeoutMs: 5000, fetchImpl: mockFetch },
    )
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(resolved.contentType).toBe('image/png')
    expect(Array.from(resolved.bytes)).toEqual(Array.from(png))
  })
})

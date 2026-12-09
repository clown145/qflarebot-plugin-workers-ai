import { describe, expect, it, vi } from 'vitest'
import {
  assertSafeHttpsUrl,
  base64ToUint8Array,
  fetchBinaryUrl,
  isBlockedHostname,
  normalizeBinaryOutput,
  resolveBinaryInput,
  sniffMimeType,
  stripDataUri,
  uint8ArrayToBase64,
} from './binary.js'
import { WorkersAIError } from './contract.js'

describe('binary & base64 utilities', () => {
  it('encodes and decodes large Uint8Array (> 128 KiB) cleanly via chunked fromCharCode', () => {
    const size = 200_000
    const src = new Uint8Array(size)
    for (let i = 0; i < size; i += 1) src[i] = i % 251
    const b64 = uint8ArrayToBase64(src)
    const back = base64ToUint8Array(b64)
    expect(back.byteLength).toBe(size)
    expect(back[0]).toBe(src[0])
    expect(back[size - 1]).toBe(src[size - 1])
  })

  it('handles multi-parameter data URI prefixes (e.g. codecs=opus) and errorCode propagation', () => {
    const raw = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02])
    const dataUri = `data:audio/ogg;codecs=opus;base64,${uint8ArrayToBase64(raw)}`
    const stripped = stripDataUri(dataUri)
    expect(stripped.contentType).toBe('audio/ogg')
    expect(Array.from(base64ToUint8Array(dataUri))).toEqual(Array.from(raw))

    const multiParam = `data:audio/webm;codecs=opus;charset=utf-8;base64,${uint8ArrayToBase64(raw)}`
    expect(stripDataUri(multiParam).contentType).toBe('audio/webm')

    // Default errorCode is bad_request; custom errorCode propagates
    expect(() => base64ToUint8Array('!!!not-base64!!!')).toThrow(WorkersAIError)
    try {
      base64ToUint8Array('!!!not-base64!!!')
    } catch (err) {
      expect((err as WorkersAIError).code).toBe('bad_request')
    }

    try {
      base64ToUint8Array('!!!not-base64!!!', 1024, 'bad_response')
    } catch (err) {
      expect((err as WorkersAIError).code).toBe('bad_response')
    }
  })

  it('uses lazy memoized base64 getter in resolveBinaryInput for binary inputs', async () => {
    const raw = new Uint8Array([1, 2, 3, 4])
    const resolved = await resolveBinaryInput(raw, { timeoutMs: 5000 })
    const desc = Object.getOwnPropertyDescriptor(resolved, 'base64')
    expect(typeof desc?.get).toBe('function')
    expect(resolved.bytes).toBe(raw)
    expect(resolved.base64).toBe(uint8ArrayToBase64(raw))
  })

  it('sniffs PNG, JPEG, WEBP, GIF, AVIF, MP4/M4A, MP3, ADTS AAC, WAV, OGG, FLAC and preserves raw PCM', () => {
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
    // ADTS AAC sync word (0xFF 0xF1 / 0xFF 0xF9) -> audio/aac (not audio/mpeg!)
    expect(sniffMimeType(new Uint8Array([0xff, 0xf1, 0x50, 0x80]), 'audio/mpeg')).toBe('audio/aac')
    expect(sniffMimeType(new Uint8Array([0xff, 0xf9, 0x50, 0x80]), 'audio/mpeg')).toBe('audio/aac')
    // MP3 frame sync (0xFF 0xFB) -> audio/mpeg
    expect(sniffMimeType(new Uint8Array([0xff, 0xfb, 0x90, 0x00]), 'application/octet-stream')).toBe('audio/mpeg')
    // Raw PCM starting with 0xFF 0xFB or 0xFF 0xF1 must NOT be mislabeled as audio/mpeg or audio/aac
    expect(sniffMimeType(new Uint8Array([0xff, 0xfb, 0x00, 0x00]), 'audio/pcm')).toBe('audio/pcm')
    expect(sniffMimeType(new Uint8Array([0xff, 0xf1, 0x00, 0x00]), 'audio/pcm')).toBe('audio/pcm')
    // ISO BMFF major brand inspection
    const avif = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]) // ....ftypavif
    expect(sniffMimeType(avif, 'image/png')).toBe('image/avif')
    const m4a = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]) // ....ftypM4A 
    expect(sniffMimeType(m4a, 'audio/mpeg')).toBe('audio/mp4')
    const isom = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]) // ....ftypisom
    expect(sniffMimeType(isom, 'audio/mpeg')).toBe('audio/mp4')
    expect(sniffMimeType(new Uint8Array([1, 2, 3]), 'image/png')).toBe('image/png')
  })

  it('normalizes ReadableStream output, enforces maxBytes, and reports bad_response on bad model base64', async () => {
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

    // Invalid base64 from upstream model must be bad_response, not bad_request
    await expect(
      normalizeBinaryOutput({ image: '!!!corrupt-base64!!!' }, { jsonFields: ['image'], fallbackMime: 'image/png' }),
    ).rejects.toMatchObject({ code: 'bad_response' })
    await expect(
      normalizeBinaryOutput('!!!corrupt-base64!!!', { jsonFields: ['image'], fallbackMime: 'image/png' }),
    ).rejects.toMatchObject({ code: 'bad_response' })
  })
})

describe('SSRF protection & fetch lifecycle on URL media inputs', () => {
  it('blocks non-HTTPS, credentials, private IPv4/IPv6, IPv6 transition prefixes, metadata.goog, .localdomain, and trailing dots', () => {
    const blockedUrls = [
      'http://example.com/a.png',
      'file:///etc/passwd',
      'https://user:pass@example.com/a.png',
      'https://localhost/a.png',
      'https://localhost./a.png',
      'https://localhost.../a.png',
      'https://foo.localhost/a.png',
      'https://localhost.localdomain/a.png',
      'https://host.localdomain./a.png',
      'https://metadata.goog/computeMetadata/v1/',
      'https://sub.metadata.goog/secret',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://127.0.0.1/a.png',
      'https://10.0.0.1/a.png',
      'https://172.16.0.1/a.png',
      'https://192.168.1.10/a.png',
      'https://169.254.169.254/latest/meta-data/',
      'https://0.0.0.0/a.png',
      'https://[::1]/a.png',
      'https://[::]/a.png',
      'https://[::127.0.0.1]/a.png', // ::/96 IPv4-compatible
      'https://[::ffff:127.0.0.1]/a.png',
      'https://[::ffff:169.254.169.254]/a.png',
      'https://[::ffff:0:127.0.0.1]/a.png', // ::ffff:0:0:0/96 IPv4-translated
      'https://[64:ff9b::127.0.0.1]/a.png', // 64:ff9b::/96 NAT64 well-known
      'https://[64:ff9b:1::1]/a.png', // 64:ff9b:1::/48 NAT64 local-use
      'https://[2002:7f00:1::1]/a.png', // 2002::/16 6to4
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

    expect(isBlockedHostname('127.0.0.1..')).toBe(true)
    expect(isBlockedHostname('metadata.goog..')).toBe(true)
    expect(isBlockedHostname('example.com')).toBe(false)
    expect(assertSafeHttpsUrl('https://cdn.example.com/img.png').hostname).toBe('cdn.example.com')
  })

  it('re-validates redirect targets, cancels unused response bodies on early returns, and handles stream timeout/error', async () => {
    // 1) Redirect response body must be cancelled
    const redirectCancel = vi.fn(async () => {})
    const redirectStream = new ReadableStream<Uint8Array>({ cancel: redirectCancel })
    const redirectResp = new Response(redirectStream, {
      status: 302,
      headers: { location: 'https://169.254.169.254/secret' },
    })
    const mockRedirectFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(redirectResp)
    await expect(
      fetchBinaryUrl('https://cdn.example.com/redirect.png', { timeoutMs: 5000, fetchImpl: mockRedirectFetch }),
    ).rejects.toMatchObject({ code: 'ssrf_blocked' })
    expect(redirectCancel).toHaveBeenCalledTimes(1)

    // 2) Non-OK response body must be cancelled
    const errCancel = vi.fn(async () => {})
    const errStream = new ReadableStream<Uint8Array>({ cancel: errCancel })
    const mockErrFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(errStream, { status: 500 }))
    await expect(
      fetchBinaryUrl('https://cdn.example.com/fail.png', { timeoutMs: 5000, fetchImpl: mockErrFetch }),
    ).rejects.toMatchObject({ code: 'upstream', status: 500 })
    expect(errCancel).toHaveBeenCalledTimes(1)

    // 3) Oversized Content-Length response body must be cancelled
    const bigCancel = vi.fn(async () => {})
    const bigStream = new ReadableStream<Uint8Array>({ cancel: bigCancel })
    const mockBigFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(bigStream, { status: 200, headers: { 'content-length': '99999999' } }),
    )
    await expect(
      fetchBinaryUrl('https://cdn.example.com/huge.png', { timeoutMs: 5000, maxBytes: 1024, fetchImpl: mockBigFetch }),
    ).rejects.toMatchObject({ code: 'bad_request' })
    expect(bigCancel).toHaveBeenCalledTimes(1)

    // 4) Stalled stream reading times out with code 'timeout'
    const stallStream = new ReadableStream<Uint8Array>({
      start() {
        // never enqueues or closes
      },
    })
    const mockStallFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(stallStream, { status: 200, headers: { 'content-type': 'image/png' } }),
    )
    await expect(
      fetchBinaryUrl('https://cdn.example.com/slow.png', { timeoutMs: 80, fetchImpl: mockStallFetch }),
    ).rejects.toMatchObject({ code: 'timeout' })

    // 5) Stream error mid-read maps to 'upstream'
    const brokenStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('socket reset'))
      },
    })
    const mockBrokenFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(brokenStream, { status: 200, headers: { 'content-type': 'image/png' } }),
    )
    await expect(
      fetchBinaryUrl('https://cdn.example.com/broken.png', { timeoutMs: 5000, fetchImpl: mockBrokenFetch }),
    ).rejects.toMatchObject({ code: 'upstream' })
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

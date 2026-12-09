import { WorkersAIError, type BinaryInput } from './contract.js'

/** 单次二进制输入/输出最大体积：6 MiB（避免在 Worker 内存与 JSON 响应中溢出） */
export const MAX_BINARY_BYTES = 6 * 1024 * 1024
const MAX_REDIRECTS = 3
const BASE64_CHUNK_BYTES = 0x8000 // 32 KiB：避开 String.fromCharCode 参数栈上限

// ---------- 分块 Base64 编解码（避免大数组栈溢出与逐字节拼接） ----------

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return ''
  const parts: string[] = []
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_BYTES, bytes.byteLength))
    parts.push(String.fromCharCode(...chunk))
  }
  return btoa(parts.join(''))
}

export function stripDataUri(input: string): { base64: string; contentType?: string } {
  const trimmed = input.trim()
  const match = /^data:([^;,]+)?(?:;[^;,]*)*;base64,([\s\S]*)$/i.exec(trimmed)
  if (match) {
    return {
      base64: match[2]!.replace(/\s+/g, ''),
      ...(match[1] ? { contentType: match[1].trim().toLowerCase() } : {}),
    }
  }
  return { base64: trimmed.replace(/\s+/g, '') }
}

const STRICT_BASE64_CHARS = /^[A-Za-z0-9+/]+={0,2}$/

export function isValidBase64(base64: string): boolean {
  if (!base64) return false
  if (base64.length % 4 === 1) return false
  if (!STRICT_BASE64_CHARS.test(base64)) return false
  if (base64.includes('=') && base64.length % 4 !== 0) return false
  return true
}

export function decodeRawBase64(
  rawBase64: string,
  maxBytes = MAX_BINARY_BYTES,
  errorCode: 'bad_request' | 'bad_response' = 'bad_request',
): Uint8Array {
  const base64 = rawBase64.replace(/\s+/g, '')
  if (!base64) {
    throw new WorkersAIError(errorCode, 'Base64 内容为空')
  }
  if (!isValidBase64(base64)) {
    throw new WorkersAIError(errorCode, 'Base64 编码格式无效')
  }
  // 粗算解码后长度提前拦截超大负载，避免 atob 分配过大字符串
  const estimatedBytes = Math.floor((base64.length * 3) / 4)
  if (estimatedBytes > maxBytes + 4) {
    throw new WorkersAIError(
      errorCode,
      `二进制数据超过大小上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`,
    )
  }
  let binary: string
  try {
    binary = atob(base64)
  } catch (cause) {
    throw new WorkersAIError(errorCode, 'Base64 编码格式无效', { cause })
  }
  if (binary.length > maxBytes) {
    throw new WorkersAIError(
      errorCode,
      `二进制数据超过大小上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`,
    )
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function base64ToUint8Array(
  input: string,
  maxBytes = MAX_BINARY_BYTES,
  errorCode: 'bad_request' | 'bad_response' = 'bad_request',
  allowDataUri = true,
): Uint8Array {
  const rawBase64 = allowDataUri ? stripDataUri(input).base64 : input
  return decodeRawBase64(rawBase64, maxBytes, errorCode)
}

// ---------- MIME 魔数识别 ----------

const UNFRAMED_AUDIO_MIMES = new Set(['audio/pcm', 'audio/basic', 'audio/l16', 'audio/x-mulaw', 'audio/x-alaw'])

export function sniffMimeType(bytes: Uint8Array, fallback = 'application/octet-stream'): string {
  const normalizedFallback = fallback.split(';')[0]?.trim().toLowerCase() ?? ''

  if (bytes.byteLength >= 8) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return 'image/png'
    }
  }
  if (bytes.byteLength >= 3) {
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg'
    }
    // GIF: 47 49 46
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      return 'image/gif'
    }
    // MP3 ID3: 49 44 33
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
      return 'audio/mpeg'
    }
  }
  if (bytes.byteLength >= 12) {
    // WEBP: RIFF....WEBP
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return 'image/webp'
    }
    // WAV: RIFF....WAVE
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x41 &&
      bytes[10] === 0x56 &&
      bytes[11] === 0x45
    ) {
      return 'audio/wav'
    }
    // ISO BMFF: ....ftyp<major_brand>
    if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
      const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!)
      if (brand === 'avif' || brand === 'avis') return 'image/avif'
      if (brand === 'heic' || brand === 'heix' || brand === 'mif1') return 'image/heic'
      if (brand === 'M4A ') return 'audio/mp4'
      if (brand === 'mp41' || brand === 'mp42' || brand === 'isom' || brand === 'iso2' || brand === 'dash') {
        return normalizedFallback.startsWith('audio/') ? 'audio/mp4' : 'video/mp4'
      }
    }
  }
  if (bytes.byteLength >= 4) {
    // OGG: OggS
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return 'audio/ogg'
    }
    // FLAC: fLaC
    if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) {
      return 'audio/flac'
    }
  }

  // 无容器原始音频（如 linear16 PCM / mulaw / alaw）样本字节极易偶然撞上 0xFF 0xE0，禁止按帧同步误判为 MP3/AAC
  if (UNFRAMED_AUDIO_MIMES.has(normalizedFallback)) {
    return fallback
  }

  if (bytes.byteLength >= 2 && bytes[0] === 0xff) {
    const b1 = bytes[1]!
    // ADTS AAC frame sync: 12-bit 0xFFF + MPEG-4/2 bit + layer === 00 -> (b1 & 0xF6) === 0xF0
    if ((b1 & 0xf6) === 0xf0) {
      return 'audio/aac'
    }
    // MP3 MPEG audio frame sync: 11-bit sync, valid MPEG version (!== 01), non-zero layer (!== 00)
    if ((b1 & 0xe0) === 0xe0 && (b1 & 0x18) !== 0x08 && (b1 & 0x06) !== 0x00) {
      return 'audio/mpeg'
    }
  }
  return fallback
}

// ---------- 流读取（带体积上限与超时取消） ----------

export async function readStreamLimited(
  stream: ReadableStream<Uint8Array>,
  maxBytes = MAX_BINARY_BYTES,
  errorCode: 'bad_request' | 'bad_response' = 'bad_response',
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) {
    void stream.cancel().catch(() => {})
    throw new WorkersAIError('timeout', '读取二进制流超时')
  }

  const reader = stream.getReader()
  const onAbort = () => {
    void reader.cancel().catch(() => {})
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {})
        throw new WorkersAIError('timeout', '读取二进制流超时')
      }
      const { done, value } = await reader.read()
      if (signal?.aborted) {
        throw new WorkersAIError('timeout', '读取二进制流超时')
      }
      if (done) break
      if (!value) continue
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
      total += chunk.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new WorkersAIError(
          errorCode,
          `二进制数据超过大小上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`,
        )
      }
      chunks.push(chunk)
    }
  } catch (err) {
    if (err instanceof WorkersAIError) throw err
    if (signal?.aborted) {
      throw new WorkersAIError('timeout', '读取二进制流超时', { cause: err })
    }
    throw err
  } finally {
    signal?.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

// ---------- SSRF 防护（IPv4 + IPv6 + 过渡前缀 + 元数据段 + 仅 HTTPS + 重定向逐跳复验） ----------

const IPV4_BLOCKED_RANGES: ReadonlyArray<{ start: number; end: number }> = [
  { start: 0x00000000, end: 0x00ffffff }, // 0.0.0.0/8 未指定
  { start: 0x0a000000, end: 0x0affffff }, // 10.0.0.0/8 私网
  { start: 0x64400000, end: 0x647fffff }, // 100.64.0.0/10 CGNAT
  { start: 0x7f000000, end: 0x7fffffff }, // 127.0.0.0/8 回环
  { start: 0xa9fe0000, end: 0xa9feffff }, // 169.254.0.0/16 链路本地与云元数据
  { start: 0xac100000, end: 0xac1fffff }, // 172.16.0.0/12 私网
  { start: 0xc0000000, end: 0xc00000ff }, // 192.0.0.0/24 IETF 协议保留
  { start: 0xc0a80000, end: 0xc0a8ffff }, // 192.168.0.0/16 私网
  { start: 0xc6120000, end: 0xc613ffff }, // 198.18.0.0/15 基准测试保留
  { start: 0xe0000000, end: 0xffffffff }, // 组播与保留段
]

function parseIpv4(host: string): number | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return undefined
  let value = 0
  for (const part of match.slice(1)) {
    const octet = Number(part)
    if (octet > 255) return undefined
    value = value * 256 + octet
  }
  return value >>> 0
}

function isBlockedIpv4(value: number): boolean {
  return IPV4_BLOCKED_RANGES.some(({ start, end }) => value >= start && value <= end)
}

function parseIpv6Groups(raw: string): number[] | undefined {
  const zoneIndex = raw.indexOf('%')
  const body = zoneIndex >= 0 ? raw.slice(0, zoneIndex) : raw
  if (!/^[0-9a-f:.]+$/i.test(body)) return undefined
  const halves = body.split('::')
  if (halves.length > 2) return undefined

  const parseSide = (text: string): number[] | undefined => {
    if (!text) return []
    const out: number[] = []
    for (const part of text.split(':')) {
      if (part.includes('.')) {
        const v4 = parseIpv4(part)
        if (v4 === undefined) return undefined
        out.push(v4 >>> 16, v4 & 0xffff)
        continue
      }
      if (!/^[0-9a-f]{1,4}$/i.test(part)) return undefined
      out.push(Number.parseInt(part, 16))
    }
    return out
  }

  const head = parseSide(halves[0] ?? '')
  if (head === undefined) return undefined
  let tail: number[] | undefined = []
  if (halves.length === 2) {
    tail = parseSide(halves[1] ?? '')
    if (tail === undefined) return undefined
  } else if (head.length !== 8) {
    return undefined
  }

  const fill = 8 - head.length - tail.length
  if (fill < 0) return undefined
  return [...head, ...new Array<number>(fill).fill(0), ...tail]
}

function isBlockedIpv6Groups(groups: number[]): boolean {
  // ::/96（覆盖 :: 未指定、::1 回环与已废弃的 IPv4-compatible 地址）
  if (groups.slice(0, 6).every((g) => g === 0)) return true
  // ::ffff:0:0/96 IPv4 映射地址
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const v4 = (((groups[6]! << 16) | groups[7]!) >>> 0)
    return isBlockedIpv4(v4)
  }
  // ::ffff:0:0:0/96 IPv4 转换前缀（RFC 2765）
  if (groups.slice(0, 4).every((g) => g === 0) && groups[4] === 0xffff && groups[5] === 0) {
    return true
  }
  // 64:ff9b::/96 NAT64 well-known 前缀（RFC 6052）
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
    return true
  }
  // 64:ff9b:1::/48 NAT64 local-use 前缀（RFC 8215）
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001) {
    return true
  }
  // 2002::/16 6to4 过渡前缀（RFC 3056）
  if (groups[0] === 0x2002) {
    return true
  }
  // 2001::/32 Teredo 隧道前缀（RFC 4380）
  if (groups[0] === 0x2001 && groups[1] === 0x0000) {
    return true
  }
  const ula = (groups[0]! & 0xfe00) === 0xfc00 // fc00::/7
  const linkLocal = (groups[0]! & 0xffc0) === 0xfe80 // fe80::/10
  const siteLocal = (groups[0]! & 0xffc0) === 0xfec0 // fec0::/10（已废弃站点本地地址）
  const multicast = (groups[0]! & 0xff00) === 0xff00 // ff00::/8
  return ula || linkLocal || siteLocal || multicast
}

const URL_IN_TEXT_RE = /[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"'`<>]+/g

function countChar(text: string, ch: string): number {
  let count = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === ch) count += 1
  }
  return count
}

/**
 * 脱敏错误消息与日志中的 URL：剥离凭据（user:pass@）、?query 与 #fragment，
 * 防止预签名媒体链接（如 ?X-Amz-Signature=... / ?token=...）泄漏。
 */
export function sanitizeUrlForError(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    parsed.username = ''
    parsed.password = ''
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString()
  } catch {
    const withoutCreds = trimmed.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/|\/\/)[^/?#]*@/, '$1')
    const withoutQuery = withoutCreds.split(/[?#]/, 1)[0] ?? ''
    return withoutQuery.replace(/[\r\n]+/g, ' ').slice(0, 200)
  }
}

/** 将错误文本内嵌的 URL 全部脱敏（剥离凭据、?query 与 #fragment）。 */
export function stripUrlQuery(text: string): string {
  if (!text) return ''
  return text.replace(URL_IN_TEXT_RE, (match) => {
    let raw = match
    let suffix = ''
    while (raw.length > 0) {
      const last = raw[raw.length - 1]!
      if (last === ',' || last === ';') {
        suffix = last + suffix
        raw = raw.slice(0, -1)
        continue
      }
      if (
        (last === ')' && countChar(raw, ')') > countChar(raw, '(')) ||
        (last === ']' && countChar(raw, ']') > countChar(raw, '[')) ||
        (last === '}' && countChar(raw, '}') > countChar(raw, '{'))
      ) {
        suffix = last + suffix
        raw = raw.slice(0, -1)
        continue
      }
      break
    }
    return sanitizeUrlForError(raw) + suffix
  })
}

export function isBlockedHostname(hostname: string): boolean {
  if (!hostname) return true
  if (hostname.startsWith('[') || hostname.includes(':')) {
    const raw = hostname.startsWith('[')
      ? hostname.endsWith(']')
        ? hostname.slice(1, -1)
        : ''
      : hostname
    if (!raw) return true
    const groups = parseIpv6Groups(raw)
    if (!groups || groups.length !== 8) return true
    return isBlockedIpv6Groups(groups)
  }

  const normalized = hostname.replace(/\.+$/, '').toLowerCase()
  if (!normalized) return true

  const v4 = parseIpv4(normalized)
  if (v4 !== undefined) return isBlockedIpv4(v4)

  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === 'localdomain' ||
    normalized.endsWith('.localdomain') ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.internal') ||
    normalized === 'metadata' ||
    normalized === 'metadata.goog' ||
    normalized.endsWith('.metadata.goog')
  ) {
    return true
  }
  return false
}

export function assertSafeHttpsUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new WorkersAIError('bad_request', `无效的 URL：${sanitizeUrlForError(rawUrl)}`)
  }
  if (parsed.protocol !== 'https:') {
    throw new WorkersAIError('ssrf_blocked', `仅允许拉取 HTTPS 资源地址，已拒绝协议：${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) {
    throw new WorkersAIError('ssrf_blocked', '不允许在资源 URL 中包含凭据')
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new WorkersAIError('ssrf_blocked', `拒绝访问内网、回环或链路本地地址：${parsed.hostname}`)
  }
  return parsed
}

export interface FetchBinaryOptions {
  timeoutMs: number
  /** 外部共享截止时间戳（毫秒）；存在时与剩余时间取最小 */
  deadline?: number
  /** 外部共享 AbortSignal（由上层统一超时控制） */
  signal?: AbortSignal
  maxBytes?: number
  fetchImpl?: typeof fetch
}

function cancelResponseBody(response: Response): void {
  void response.body?.cancel().catch(() => {})
}

export async function fetchBinaryUrl(
  rawUrl: string,
  options: FetchBinaryOptions,
): Promise<{ bytes: Uint8Array; contentType?: string }> {
  const maxBytes = options.maxBytes ?? MAX_BINARY_BYTES
  const fetchFn = options.fetchImpl ?? fetch
  let currentUrl = assertSafeHttpsUrl(rawUrl)

  if (options.signal?.aborted) {
    throw new WorkersAIError('timeout', `拉取远程媒体超时（${options.timeoutMs} ms）`)
  }
  const now = Date.now()
  const effectiveDeadline =
    options.deadline !== undefined ? Math.min(options.deadline, now + options.timeoutMs) : now + options.timeoutMs
  const effectiveTimeoutMs = effectiveDeadline - now
  if (effectiveTimeoutMs <= 0) {
    throw new WorkersAIError('timeout', `拉取远程媒体超时（${options.timeoutMs} ms）`)
  }

  const controller = new AbortController()
  let timedOut = false

  const onParentAbort = () => {
    timedOut = true
    controller.abort(options.signal?.reason)
  }
  options.signal?.addEventListener('abort', onParentAbort, { once: true })

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, effectiveTimeoutMs)

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      let response: Response
      try {
        response = await fetchFn(currentUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
        })
      } catch (err) {
        if (timedOut || controller.signal.aborted) {
          throw new WorkersAIError('timeout', `拉取远程媒体超时（${options.timeoutMs} ms）`, { cause: err })
        }
        throw new WorkersAIError(
          'upstream',
          `拉取远程媒体失败：${stripUrlQuery(err instanceof Error ? err.message : String(err))}`,
          { cause: err },
        )
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        cancelResponseBody(response)
        if (!location) {
          throw new WorkersAIError('bad_response', `远程媒体重定向缺少 Location 头（HTTP ${response.status}）`)
        }
        if (hop >= MAX_REDIRECTS) {
          throw new WorkersAIError('bad_response', `远程媒体重定向次数超过上限（${MAX_REDIRECTS} 次）`)
        }
        let nextUrl: URL
        try {
          nextUrl = new URL(location, currentUrl)
        } catch {
          throw new WorkersAIError('bad_response', '远程媒体重定向目标无效')
        }
        currentUrl = assertSafeHttpsUrl(nextUrl.toString())
        continue
      }

      if (!response.ok) {
        cancelResponseBody(response)
        throw new WorkersAIError('upstream', `拉取远程媒体失败（HTTP ${response.status}）`, {
          status: response.status,
        })
      }

      const contentLength = response.headers.get('content-length')
      if (contentLength) {
        const declared = Number(contentLength)
        if (Number.isFinite(declared) && declared > maxBytes) {
          cancelResponseBody(response)
          throw new WorkersAIError(
            'bad_request',
            `远程媒体超过大小上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`,
          )
        }
      }

      let bytes: Uint8Array
      try {
        if (response.body) {
          bytes = await readStreamLimited(response.body, maxBytes, 'bad_request', controller.signal)
        } else {
          const buf = new Uint8Array(await response.arrayBuffer())
          if (timedOut || controller.signal.aborted) {
            throw new WorkersAIError('timeout', `拉取远程媒体超时（${options.timeoutMs} ms）`)
          }
          if (buf.byteLength > maxBytes) {
            throw new WorkersAIError(
              'bad_request',
              `远程媒体超过大小上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`,
            )
          }
          bytes = buf
        }
      } catch (err) {
        if (err instanceof WorkersAIError) {
          if (err.code === 'timeout') {
            throw new WorkersAIError('timeout', `拉取远程媒体超时（${options.timeoutMs} ms）`, { cause: err })
          }
          throw err
        }
        if (timedOut || controller.signal.aborted) {
          throw new WorkersAIError('timeout', `拉取远程媒体超时（${options.timeoutMs} ms）`, { cause: err })
        }
        throw new WorkersAIError(
          'upstream',
          `读取远程媒体失败：${stripUrlQuery(err instanceof Error ? err.message : String(err))}`,
          { cause: err },
        )
      }

      const headerType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      return { bytes, ...(headerType ? { contentType: headerType } : {}) }
    }
    throw new WorkersAIError('bad_response', '远程媒体重定向异常终止')
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onParentAbort)
  }
}

export interface ResolvedBinary {
  bytes: Uint8Array
  /** 惰性按需计算并缓存，避免仅消费 bytes 的适配器（如 FLUX.2 Multipart / Nova 3）额外编码 */
  readonly base64: string
  contentType?: string
}

function makeResolvedBinary(
  bytes: Uint8Array,
  initialBase64?: string,
  contentType?: string,
): ResolvedBinary {
  let cachedBase64 = initialBase64
  return {
    bytes,
    get base64(): string {
      if (cachedBase64 === undefined) {
        cachedBase64 = uint8ArrayToBase64(bytes)
      }
      return cachedBase64
    },
    ...(contentType ? { contentType } : {}),
  }
}

export async function resolveBinaryInput(
  input: BinaryInput,
  options: FetchBinaryOptions,
): Promise<ResolvedBinary> {
  const maxBytes = options.maxBytes ?? MAX_BINARY_BYTES

  if (input instanceof Uint8Array) {
    if (input.byteLength === 0) throw new WorkersAIError('bad_request', '二进制输入不能为空')
    if (input.byteLength > maxBytes) {
      throw new WorkersAIError('bad_request', `输入文件超过大小上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`)
    }
    return makeResolvedBinary(input)
  }

  if (input instanceof ArrayBuffer) {
    const bytes = new Uint8Array(input)
    if (bytes.byteLength === 0) throw new WorkersAIError('bad_request', '二进制输入不能为空')
    if (bytes.byteLength > maxBytes) {
      throw new WorkersAIError('bad_request', `输入文件超过大小上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`)
    }
    return makeResolvedBinary(bytes)
  }

  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!trimmed) throw new WorkersAIError('bad_request', '媒体输入字符串不能为空')
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
      const fetched = await fetchBinaryUrl(trimmed, options)
      if (fetched.bytes.byteLength === 0) throw new WorkersAIError('bad_response', '远程媒体响应为空')
      return makeResolvedBinary(fetched.bytes, undefined, fetched.contentType)
    }
    const { base64, contentType } = stripDataUri(trimmed)
    const bytes = decodeRawBase64(base64, maxBytes, 'bad_request')
    if (bytes.byteLength === 0) throw new WorkersAIError('bad_request', 'Base64 内容不能为空')
    return makeResolvedBinary(bytes, base64, contentType)
  }

  if (typeof input === 'object' && input !== null) {
    if ('url' in input && typeof input.url === 'string') {
      const fetched = await fetchBinaryUrl(input.url.trim(), options)
      if (fetched.bytes.byteLength === 0) throw new WorkersAIError('bad_response', '远程媒体响应为空')
      return makeResolvedBinary(fetched.bytes, undefined, fetched.contentType)
    }
    if ('base64' in input && typeof input.base64 === 'string') {
      const { base64, contentType } = stripDataUri(input.base64)
      const bytes = decodeRawBase64(base64, maxBytes, 'bad_request')
      if (bytes.byteLength === 0) throw new WorkersAIError('bad_request', 'Base64 内容不能为空')
      const mime = input.contentType ?? contentType
      return makeResolvedBinary(bytes, base64, mime)
    }
    if ('bytes' in input && (input.bytes instanceof Uint8Array || input.bytes instanceof ArrayBuffer)) {
      const bytes = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes)
      if (bytes.byteLength === 0) throw new WorkersAIError('bad_request', '二进制输入不能为空')
      if (bytes.byteLength > maxBytes) {
        throw new WorkersAIError('bad_request', `输入文件超过大小上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`)
      }
      return makeResolvedBinary(bytes, undefined, input.contentType)
    }
  }

  throw new WorkersAIError('bad_request', '无法识别的二进制输入格式，请传 Uint8Array、Base64 字符串或 { url / base64 / bytes }')
}

const ERROR_SNIPPET_MAX_BYTES = 2048
const BINARY_STRING_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\uffff]/

function formatCloudflareErrors(errors: unknown[]): string {
  const parts: string[] = []
  for (const item of errors) {
    if (typeof item === 'string' && item.trim()) {
      parts.push(item.trim())
    } else if (typeof item === 'object' && item !== null) {
      const rec = item as Record<string, unknown>
      const msg = typeof rec['message'] === 'string' ? rec['message'].trim() : ''
      const code = rec['code'] !== undefined ? String(rec['code']) : ''
      if (msg && code) parts.push(`[${code}] ${msg}`)
      else if (msg) parts.push(msg)
      else if (code) parts.push(`code ${code}`)
    }
  }
  return parts.join('; ').slice(0, 300) || '上游返回错误'
}

function extractUpstreamErrorDetail(snippet: string): string {
  const trimmed = snippet.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        if (Array.isArray(rec['errors']) && rec['errors'].length > 0) {
          return formatCloudflareErrors(rec['errors'])
        }
        if (typeof rec['error'] === 'string' && rec['error'].trim()) {
          return rec['error'].trim().slice(0, 300)
        }
        if (typeof rec['message'] === 'string' && rec['message'].trim()) {
          return rec['message'].trim().slice(0, 300)
        }
      }
    } catch {
      // ignore truncated JSON and fall back to raw snippet
    }
  }
  return trimmed.slice(0, 300)
}

async function readResponseSnippet(
  response: Response,
  maxBytes = ERROR_SNIPPET_MAX_BYTES,
  signal?: AbortSignal,
): Promise<string> {
  if (!response.body) {
    if (signal?.aborted) return ''
    try {
      const buf = new Uint8Array(await response.arrayBuffer())
      return new TextDecoder().decode(buf.subarray(0, maxBytes))
    } catch {
      return ''
    }
  }

  if (signal?.aborted) {
    cancelResponseBody(response)
    return ''
  }

  const reader = response.body.getReader()
  const onAbort = () => {
    void reader.cancel().catch(() => {})
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < maxBytes) {
      if (signal?.aborted) break
      const { done, value } = await reader.read()
      if (done || !value) break
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
      const remain = maxBytes - total
      if (chunk.byteLength > remain) {
        chunks.push(chunk.subarray(0, remain))
        total += remain
        break
      }
      chunks.push(chunk)
      total += chunk.byteLength
    }
  } catch {
    // 忽略错误体读取异常，保留已收集片段
  } finally {
    signal?.removeEventListener('abort', onAbort)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }

  if (total === 0) return ''
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(out)
}

function normalizeResponseMime(headerType: string, fallbackMime: string): string {
  const normalized = headerType === 'audio/mp3' ? 'audio/mpeg' : headerType
  if (!normalized || normalized === 'application/octet-stream') {
    return fallbackMime
  }
  return normalized
}

/**
 * 将 Workers AI 返回的任意二进制输出（ReadableStream / Response / Uint8Array / ArrayBuffer /
 * `{ image: base64 }` / `{ audio: base64 }` / base64 string）统一规整为 base64 + contentType + byteSize。
 */
export async function normalizeBinaryOutput(
  output: unknown,
  options: {
    jsonFields: readonly string[]
    fallbackMime: string
    maxBytes?: number
    signal?: AbortSignal
  },
): Promise<{ base64: string; contentType: string; byteSize: number }> {
  const maxBytes = options.maxBytes ?? MAX_BINARY_BYTES

  if (output instanceof Uint8Array) {
    if (output.byteLength === 0) throw new WorkersAIError('bad_response', '模型返回了空的二进制数据')
    if (output.byteLength > maxBytes) {
      throw new WorkersAIError('bad_response', `模型返回的数据超过上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`)
    }
    return {
      base64: uint8ArrayToBase64(output),
      contentType: sniffMimeType(output, options.fallbackMime),
      byteSize: output.byteLength,
    }
  }

  if (output instanceof ArrayBuffer) {
    const bytes = new Uint8Array(output)
    return normalizeBinaryOutput(bytes, options)
  }

  if (typeof Response !== 'undefined' && output instanceof Response) {
    // 1) 必须先检查 HTTP 状态码，绝不能把错误响应体当作图片/音频字节解码
    if (!output.ok) {
      const snippet = await readResponseSnippet(output, ERROR_SNIPPET_MAX_BYTES, options.signal)
      const detail = extractUpstreamErrorDetail(snippet)
      throw new WorkersAIError(
        'upstream',
        `Workers AI 返回异常状态（HTTP ${output.status}）${detail ? `：${detail}` : ''}`,
        { status: output.status, ...(detail ? { detail } : {}) },
      )
    }

    const headerType = output.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''

    // 2) JSON 响应（例如含 Base64 媒体字段或 { result: { image | audio } } 或 { errors }）
    if (headerType === 'application/json' || headerType.endsWith('+json')) {
      const maxJsonBytes = Math.ceil((maxBytes * 4) / 3) + 64 * 1024
      const contentLength = output.headers.get('content-length')
      if (contentLength) {
        const declared = Number(contentLength)
        if (Number.isFinite(declared) && declared > maxJsonBytes) {
          cancelResponseBody(output)
          throw new WorkersAIError('bad_response', '模型返回的 JSON 响应超过体积上限')
        }
      }
      let parsed: unknown
      try {
        const jsonBytes = output.body
          ? await readStreamLimited(output.body, maxJsonBytes, 'bad_response', options.signal)
          : new Uint8Array(await output.arrayBuffer())
        if (options.signal?.aborted) {
          throw new WorkersAIError('timeout', '读取模型 JSON 响应超时')
        }
        if (jsonBytes.byteLength > maxJsonBytes) {
          throw new WorkersAIError('bad_response', '模型返回的 JSON 响应超过体积上限')
        }
        parsed = JSON.parse(new TextDecoder().decode(jsonBytes))
      } catch (err) {
        cancelResponseBody(output)
        if (err instanceof WorkersAIError) throw err
        if (options.signal?.aborted) {
          throw new WorkersAIError('timeout', '读取模型 JSON 响应超时', { cause: err })
        }
        throw new WorkersAIError('bad_response', '模型返回了无法解析的 JSON 响应', { cause: err })
      }
      return normalizeBinaryOutput(parsed, options)
    }

    // 3) 原生二进制流响应
    const contentLength = output.headers.get('content-length')
    if (contentLength) {
      const declared = Number(contentLength)
      if (Number.isFinite(declared) && declared > maxBytes) {
        cancelResponseBody(output)
        throw new WorkersAIError('bad_response', `模型返回的数据超过上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`)
      }
    }
    let bytes: Uint8Array
    try {
      bytes = output.body
        ? await readStreamLimited(output.body, maxBytes, 'bad_response', options.signal)
        : new Uint8Array(await output.arrayBuffer())
    } catch (err) {
      cancelResponseBody(output)
      if (err instanceof WorkersAIError) throw err
      if (options.signal?.aborted) {
        throw new WorkersAIError('timeout', '读取模型二进制响应超时', { cause: err })
      }
      throw new WorkersAIError(
        'upstream',
        `读取模型二进制响应失败：${stripUrlQuery(err instanceof Error ? err.message : String(err))}`,
        { cause: err },
      )
    }
    if (options.signal?.aborted) {
      throw new WorkersAIError('timeout', '读取模型二进制响应超时')
    }
    if (bytes.byteLength === 0) throw new WorkersAIError('bad_response', '模型返回了空的 HTTP 响应体')
    if (bytes.byteLength > maxBytes) {
      throw new WorkersAIError('bad_response', `模型返回的数据超过上限（最大 ${Math.round(maxBytes / 1024 / 1024)} MiB）`)
    }
    const effectiveFallback = normalizeResponseMime(headerType, options.fallbackMime)
    return {
      base64: uint8ArrayToBase64(bytes),
      contentType: sniffMimeType(bytes, effectiveFallback),
      byteSize: bytes.byteLength,
    }
  }

  if (typeof ReadableStream !== 'undefined' && output instanceof ReadableStream) {
    const bytes = await readStreamLimited(
      output as ReadableStream<Uint8Array>,
      maxBytes,
      'bad_response',
      options.signal,
    )
    if (bytes.byteLength === 0) throw new WorkersAIError('bad_response', '模型返回了空的二进制流')
    return {
      base64: uint8ArrayToBase64(bytes),
      contentType: sniffMimeType(bytes, options.fallbackMime),
      byteSize: bytes.byteLength,
    }
  }

  if (typeof output === 'string') {
    if (!output.trim()) {
      throw new WorkersAIError('bad_response', '模型返回了空的字符串媒体数据')
    }
    if (BINARY_STRING_CONTROL_RE.test(output)) {
      throw new WorkersAIError(
        'bad_response',
        '模型返回了非 Base64 的原始二进制字符串，无法解析（二进制输出模型需启用 returnRawResponse）',
      )
    }
    const { base64, contentType } = stripDataUri(output)
    if (!isValidBase64(base64)) {
      throw new WorkersAIError('bad_response', '模型返回的字符串不是合法的 Base64 媒体数据')
    }
    const bytes = decodeRawBase64(base64, maxBytes, 'bad_response')
    if (bytes.byteLength === 0) throw new WorkersAIError('bad_response', '模型返回了空的 Base64 数据')
    return {
      base64,
      contentType: sniffMimeType(bytes, contentType ?? options.fallbackMime),
      byteSize: bytes.byteLength,
    }
  }

  if (typeof output === 'object' && output !== null && !Array.isArray(output)) {
    const record = output as Record<string, unknown>
    if (Array.isArray(record['errors']) && record['errors'].length > 0) {
      const detail = formatCloudflareErrors(record['errors'])
      throw new WorkersAIError('upstream', `Workers AI 返回错误：${detail}`, { detail })
    }
    for (const field of options.jsonFields) {
      const value = record[field]
      if (typeof value === 'string' && value.trim()) {
        if (BINARY_STRING_CONTROL_RE.test(value)) {
          throw new WorkersAIError('bad_response', `模型返回字段 ${field} 包含非 Base64 原始二进制字符`)
        }
        const { base64, contentType } = stripDataUri(value)
        const bytes = decodeRawBase64(base64, maxBytes, 'bad_response')
        if (bytes.byteLength === 0) throw new WorkersAIError('bad_response', `模型返回字段 ${field} 为空`)
        return {
          base64,
          contentType: sniffMimeType(bytes, contentType ?? options.fallbackMime),
          byteSize: bytes.byteLength,
        }
      }
      if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
        return normalizeBinaryOutput(value, options)
      }
    }
    if (
      record['result'] !== undefined &&
      record['result'] !== null &&
      typeof record['result'] === 'object' &&
      !Array.isArray(record['result'])
    ) {
      const nested = record['result'] as Record<string, unknown>
      for (const field of options.jsonFields) {
        const value = nested[field]
        if (typeof value === 'string' && value.trim()) {
          return normalizeBinaryOutput(nested, options)
        }
        if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
          return normalizeBinaryOutput(value, options)
        }
      }
    }
  }

  throw new WorkersAIError('bad_response', '模型返回了无法解析的媒体响应格式')
}

// Sends one HTTP request from the worker (Node). Used to send .http requests and to probe
// Swagger, health and dashboard links.
//
// Node keeps its own CA list, so the ASP.NET Core dev certificate is not trusted there even when
// Windows trusts it. Certificate checks are therefore skipped for loopback hosts only.
import http from 'node:http'
import https from 'node:https'
import zlib from 'node:zlib'

export type HttpResult = {
  status: number
  statusText: string
  headers: [string, string][]
  body: string
  truncated: boolean
  size: number
  durationMs: number
  error: string | null
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export const isLoopback = (url: string): boolean => {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return LOOPBACK.has(host) || host.endsWith('.localhost')
  } catch {
    return false
  }
}

const TEXTUAL = /^(text\/|application\/(json|xml|javascript|problem\+json|problem\+xml|x-www-form-urlencoded|graphql|[\w.+-]*\+(json|xml)))/i

function decode(buffer: Buffer, encoding: string | undefined): Buffer {
  try {
    switch ((encoding ?? '').toLowerCase()) {
      case 'gzip':
        return zlib.gunzipSync(buffer)
      case 'deflate':
        return zlib.inflateSync(buffer)
      case 'br':
        return zlib.brotliDecompressSync(buffer)
      default:
        return buffer
    }
  } catch {
    return buffer
  }
}

export function sendHttp(options: {
  method: string
  url: string
  headers?: [string, string][]
  body?: string
  timeoutMs?: number
  maxBytes?: number
}): Promise<HttpResult> {
  const { method, url, headers = [], body = '', timeoutMs = 30000, maxBytes = 512 * 1024 } = options
  const started = Date.now()
  const failed = (error: string): HttpResult => ({
    status: 0,
    statusText: '',
    headers: [],
    body: '',
    truncated: false,
    size: 0,
    durationMs: Date.now() - started,
    error
  })
  let target: URL
  try {
    target = new URL(url)
  } catch {
    return Promise.resolve(failed(`Not a valid URL: ${url}`))
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:')
    return Promise.resolve(failed(`Only http and https URLs can be sent (${target.protocol}).`))

  const outHeaders: Record<string, string> = {}
  for (const [k, v] of headers) outHeaders[k] = v
  if (!Object.keys(outHeaders).some((k) => k.toLowerCase() === 'user-agent')) outHeaders['User-Agent'] = 'OrcaDotNet'
  const payload = body ? Buffer.from(body, 'utf8') : null
  if (payload && !Object.keys(outHeaders).some((k) => k.toLowerCase() === 'content-length'))
    outHeaders['Content-Length'] = String(payload.length)

  return new Promise((resolve) => {
    const lib = target.protocol === 'https:' ? https : http
    const req = lib.request(
      target,
      {
        method,
        headers: outHeaders,
        timeout: timeoutMs,
        ...(target.protocol === 'https:' && isLoopback(url) ? { rejectUnauthorized: false } : {})
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        let truncated = false
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size <= maxBytes) chunks.push(chunk)
          else truncated = true
        })
        res.on('end', () => {
          const raw = decode(Buffer.concat(chunks), res.headers['content-encoding'] as string | undefined)
          const type = String(res.headers['content-type'] ?? '')
          const textual = !type || TEXTUAL.test(type)
          const pairs: [string, string][] = []
          for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) pairs.push([res.rawHeaders[i], res.rawHeaders[i + 1]])
          resolve({
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? '',
            headers: pairs,
            body: textual ? raw.toString('utf8') : `<${type || 'binary'} content, ${size} bytes>`,
            truncated,
            size,
            durationMs: Date.now() - started,
            error: null
          })
        })
        res.on('error', (e: Error) => resolve(failed(e.message)))
      }
    )
    req.on('timeout', () => req.destroy(new Error(`No answer within ${Math.round(timeoutMs / 1000)} s.`)))
    req.on('error', (e: Error & { code?: string }) =>
      resolve(failed(e.code === 'ECONNREFUSED' ? `Connection refused: nothing listens on ${target.host}.` : e.message))
    )
    if (payload) req.write(payload)
    req.end()
  })
}

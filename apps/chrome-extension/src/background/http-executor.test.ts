import { describe, expect, it, vi } from 'vitest'
import {
  HTTP_STREAM_DEADLINE_MS,
  MAX_HTTP_RESPONSE_BYTES,
  MAX_HTTP_TEXT_CHARS,
} from '../shared/network-types'
import { isPrivateHostname } from '../shared/network-url'
import {
  classifyResponseBody,
  decodeText,
  echoResponseHeaders,
  executeHttpRequest,
  looksLikeText,
  parseHttpRequestArgs,
  suggestedFileName,
} from './http-executor'

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

interface FakeResponseInit {
  status?: number
  url?: string
  headers?: Record<string, string>
  chunks?: Uint8Array[]
  body?: unknown
}

function fakeResponse(init: FakeResponseInit = {}): Response {
  const chunks = init.chunks ?? []
  let index = 0
  const body =
    init.body ??
    ({
      getReader: () => ({
        read: async () =>
          index < chunks.length ? { done: false, value: chunks[index++] } : { done: true, value: undefined },
        cancel: async () => {},
      }),
    } as unknown)

  return {
    status: init.status ?? 200,
    url: init.url ?? 'https://example.com/api',
    headers: new Headers(init.headers ?? {}),
    body,
    arrayBuffer: async () => {
      const merged = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
      let offset = 0
      for (const chunk of chunks) {
        merged.set(chunk, offset)
        offset += chunk.byteLength
      }
      return merged.buffer
    },
  } as unknown as Response
}

const allowAll = async () => true

function run(
  args: Record<string, unknown>,
  response: Response,
  extra: Record<string, unknown> = {},
) {
  return executeHttpRequest(args, {
    fetchImpl: (async () => response) as unknown as typeof fetch,
    checkPermission: allowAll,
    ...extra,
  })
}

describe('parseHttpRequestArgs', () => {
  it('accepts only http and https URLs', () => {
    expect(parseHttpRequestArgs({ url: 'https://example.com/a' }).ok).toBe(true)
    expect(parseHttpRequestArgs({ url: 'http://localhost:3000/a' }).ok).toBe(true)

    for (const url of ['file:///C:/x', 'javascript:alert(1)', 'data:text/plain,hi', 'chrome://settings']) {
      const outcome = parseHttpRequestArgs({ url })
      expect(outcome.ok).toBe(false)
      if (!outcome.ok) expect(outcome.code).toBe('blocked_url')
    }
  })

  it('rejects malformed URLs and unknown methods', () => {
    expect(parseHttpRequestArgs({}).ok).toBe(false)
    expect(parseHttpRequestArgs({ url: 'not-a-url' }).ok).toBe(false)
    const method = parseHttpRequestArgs({ url: 'https://example.com', method: 'TRACE' })
    expect(method.ok).toBe(false)
    if (!method.ok) expect(method.code).toBe('invalid_args')
  })

  it('merges query parameters into the URL', () => {
    const outcome = parseHttpRequestArgs({
      url: 'https://example.com/search?page=1',
      query: { q: 'books', limit: 20, exact: true },
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const url = outcome.value.url
    expect(url.searchParams.get('page')).toBe('1')
    expect(url.searchParams.get('q')).toBe('books')
    expect(url.searchParams.get('limit')).toBe('20')
    expect(url.searchParams.get('exact')).toBe('true')
  })

  it('encodes JSON bodies and sets the content type', () => {
    const outcome = parseHttpRequestArgs({
      url: 'https://example.com/api',
      method: 'POST',
      body: '{"name":"x"}',
      body_type: 'json',
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.value.body).toBe('{"name":"x"}')
    expect(outcome.value.headers['Content-Type']).toBe('application/json')
  })

  it('encodes form bodies from JSON object text', () => {
    const outcome = parseHttpRequestArgs({
      url: 'https://example.com/api',
      method: 'POST',
      body: '{"a":"1","b":2}',
      body_type: 'form',
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.value.body).toBe('a=1&b=2')
  })

  it('rejects invalid JSON, bodies on GET, and oversized bodies', () => {
    expect(
      parseHttpRequestArgs({
        url: 'https://example.com',
        method: 'POST',
        body: '{bad',
        body_type: 'json',
      }).ok,
    ).toBe(false)

    const getWithBody = parseHttpRequestArgs({
      url: 'https://example.com',
      body: 'x',
      body_type: 'text',
    })
    expect(getWithBody.ok).toBe(false)
    if (!getWithBody.ok) expect(getWithBody.code).toBe('invalid_args')

    const huge = parseHttpRequestArgs({
      url: 'https://example.com',
      method: 'POST',
      body: 'a'.repeat(1024 * 1024 + 10),
      body_type: 'text',
    })
    expect(huge.ok).toBe(false)
  })

  it('rejects forbidden request headers such as Cookie', () => {
    const outcome = parseHttpRequestArgs({
      url: 'https://example.com',
      headers: { Cookie: 'session=1' },
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.code).toBe('invalid_args')
      expect(outcome.message).toContain('include_cookie')
    }
  })

  it('allows Authorization headers', () => {
    const outcome = parseHttpRequestArgs({
      url: 'https://example.com',
      headers: { Authorization: 'Bearer token-value' },
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.value.headers.Authorization).toBe('Bearer token-value')
  })

  it('caps max_response_bytes at the 30 MB hard limit', () => {
    const outcome = parseHttpRequestArgs({
      url: 'https://example.com',
      max_response_bytes: 100 * 1024 * 1024,
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.value.maxResponseBytes).toBe(MAX_HTTP_RESPONSE_BYTES)
  })

  it('defaults to GET, auto response mode and no cookies', () => {
    const outcome = parseHttpRequestArgs({ url: 'https://example.com' })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.value.method).toBe('GET')
    expect(outcome.value.responseMode).toBe('auto')
    expect(outcome.value.includeCookie).toBe(false)
  })
})

describe('classifyResponseBody', () => {
  it('classifies JSON and plain text as text', () => {
    expect(classifyResponseBody({ contentType: 'application/json', bytes: utf8('{}'), mode: 'auto' })).toEqual(
      { kind: 'text', mimeType: 'application/json' },
    )
    expect(classifyResponseBody({ contentType: 'text/plain; charset=utf-8', bytes: utf8('hi'), mode: 'auto' })).toEqual(
      { kind: 'text', mimeType: 'text/plain' },
    )
    expect(classifyResponseBody({ contentType: 'application/vnd.api+json', bytes: utf8('{}'), mode: 'auto' })).toEqual(
      { kind: 'text', mimeType: 'application/vnd.api+json' },
    )
  })

  it('uses magic bytes over a wrong content type', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    expect(classifyResponseBody({ contentType: 'application/octet-stream', bytes: png, mode: 'auto' })).toEqual(
      { kind: 'image', mimeType: 'image/png' },
    )
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(classifyResponseBody({ contentType: 'image/png', bytes: jpeg, mode: 'auto' })).toEqual(
      { kind: 'image', mimeType: 'image/jpeg' },
    )
  })

  it('sends PDFs and unknown binaries to the file branch', () => {
    const pdf = utf8('%PDF-1.7 ...')
    expect(classifyResponseBody({ contentType: 'application/pdf', bytes: pdf, mode: 'auto' })).toEqual(
      { kind: 'file', mimeType: 'application/pdf' },
    )
    const binary = new Uint8Array([0x00, 0x01, 0x02, 0x03])
    expect(
      classifyResponseBody({ contentType: 'application/octet-stream', bytes: binary, mode: 'auto' }),
    ).toEqual({ kind: 'file', mimeType: 'application/octet-stream' })
  })

  it('refuses to force binary into text when the mode is explicit', () => {
    const binary = new Uint8Array([0x00, 0x01, 0x02, 0x03])
    const result = classifyResponseBody({ contentType: 'application/octet-stream', bytes: binary, mode: 'text' })
    expect(result.kind).toBe('error')

    const notImage = classifyResponseBody({ contentType: 'text/plain', bytes: utf8('hi'), mode: 'media' })
    expect(notImage.kind).toBe('error')
  })

  it('recognises text without a content type', () => {
    expect(classifyResponseBody({ contentType: null, bytes: utf8('hello world'), mode: 'auto' }).kind).toBe('text')
    expect(looksLikeText(utf8('hello'))).toBe(true)
    expect(looksLikeText(new Uint8Array([0, 1, 2]))).toBe(false)
  })
})

describe('response handling', () => {
  it('returns text with status and filtered headers', async () => {
    const outcome = await run(
      { url: 'https://example.com/api' },
      fakeResponse({
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': 'session=secret',
          'x-custom': 'ok',
        },
        chunks: [utf8('{"ok":true}')],
      }),
    )

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.result.kind).toBe('text')
    if (outcome.result.kind !== 'text') return
    expect(outcome.result.status).toBe(200)
    expect(outcome.result.body).toBe('{"ok":true}')
    expect(outcome.result.headers['x-custom']).toBe('ok')
    expect(outcome.result.headers['set-cookie']).toBeUndefined()
    expect(outcome.result.truncated).toBe(false)
  })

  it('keeps non-2xx responses as normal results', async () => {
    const outcome = await run(
      { url: 'https://example.com/api' },
      fakeResponse({
        status: 404,
        headers: { 'content-type': 'text/plain' },
        chunks: [utf8('not found')],
      }),
    )

    expect(outcome.ok).toBe(true)
    if (!outcome.ok || outcome.result.kind !== 'text') return
    expect(outcome.result.status).toBe(404)
    expect(outcome.result.body).toBe('not found')
  })

  it('rejects early when Content-Length exceeds the limit', async () => {
    const cancel = vi.fn(async () => {})
    const response = fakeResponse({ headers: { 'content-length': '999999' } })
    ;(response as unknown as { body: { cancel: () => Promise<void> } }).body = { cancel }

    const outcome = await run({ url: 'https://example.com', max_response_bytes: 1024 }, response)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('response_too_large')
    expect(cancel).toHaveBeenCalled()
  })

  it('cancels the reader when the stream exceeds the limit', async () => {
    const cancel = vi.fn(async () => {})
    let index = 0
    const chunks = [new Uint8Array(6), new Uint8Array(6), new Uint8Array(6)]
    const response = fakeResponse({
      body: {
        getReader: () => ({
          read: async () =>
            index < chunks.length ? { done: false, value: chunks[index++] } : { done: true, value: undefined },
          cancel,
        }),
      },
    })

    const outcome = await run({ url: 'https://example.com', max_response_bytes: 10 }, response)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('response_too_large')
    expect(cancel).toHaveBeenCalled()
  })

  it('stops aggregating after the 120 s deadline', async () => {
    // 每次取时钟前进 70 秒：第 2 块之后累计已超过 120 秒
    let clock = 70_000
    const now = () => {
      clock += 70_000
      return clock
    }
    let index = 0
    const chunks = [new Uint8Array(1), new Uint8Array(1), new Uint8Array(1)]
    const response = fakeResponse({
      body: {
        getReader: () => ({
          read: async () =>
            index < chunks.length ? { done: false, value: chunks[index++] } : { done: true, value: undefined },
          cancel: async () => {},
        }),
      },
    })

    const outcome = await run({ url: 'https://example.com' }, response, { now })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('stream_timeout')
    expect(HTTP_STREAM_DEADLINE_MS).toBe(120_000)
  })

  it('truncates oversized text and reports the flag', async () => {
    const text = 'a'.repeat(MAX_HTTP_TEXT_CHARS + 5_000)
    const outcome = await run(
      { url: 'https://example.com' },
      fakeResponse({ headers: { 'content-type': 'text/plain' }, chunks: [utf8(text)] }),
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok || outcome.result.kind !== 'text') return
    expect(outcome.result.truncated).toBe(true)
    expect(outcome.result.body.length).toBeLessThan(text.length)
    expect(outcome.result.body).toContain('响应已截断')
    expect(outcome.result.totalBytes).toBe(text.length)
  })

  it('saves images to the media store', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    const saveImage = vi.fn(async () => ({ mediaId: 'media-1' }))
    const outcome = await run(
      { url: 'https://example.com/picture', sessionId: 'session-1' },
      fakeResponse({ headers: { 'content-type': 'image/png' }, chunks: [png] }),
      { saveImage },
    )

    expect(saveImage).toHaveBeenCalledTimes(1)
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.result).toMatchObject({
      kind: 'image',
      mediaId: 'media-1',
      mimeType: 'image/png',
      byteLength: png.byteLength,
    })
  })

  it('falls back to the file branch when the media store rejects', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    const saveImage = vi.fn(async () => {
      throw new Error('quota exceeded')
    })
    const outcome = await run(
      { url: 'https://example.com/picture' },
      fakeResponse({ headers: { 'content-type': 'image/png' }, chunks: [png] }),
      { saveImage },
    )

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.result.kind).toBe('file')
  })

  it('reports media_save_failed when the response mode explicitly asks for media', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    const saveImage = vi.fn(async () => {
      throw new Error('quota exceeded')
    })
    const outcome = await run(
      { url: 'https://example.com/picture', response_mode: 'media' },
      fakeResponse({ headers: { 'content-type': 'image/png' }, chunks: [png] }),
      { saveImage },
    )

    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('media_save_failed')
  })

  it('returns files as base64 with a file name from Content-Disposition', async () => {
    const outcome = await run(
      { url: 'https://example.com/download' },
      fakeResponse({
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': "attachment; filename*=UTF-8''report%20final.pdf",
        },
        chunks: [utf8('%PDF-1.7')],
      }),
    )

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.result.kind).toBe('file')
    if (outcome.result.kind !== 'file') return
    expect(outcome.result.fileName).toBe('report final.pdf')
    expect(outcome.result.mimeType).toBe('application/pdf')
    expect(outcome.result.bytesBase64).toBe(btoa('%PDF-1.7'))
  })

  it('reports permission_required when the origin is not granted', async () => {
    const outcome = await executeHttpRequest(
      { url: 'https://example.com' },
      {
        fetchImpl: (async () => fakeResponse()) as unknown as typeof fetch,
        checkPermission: async () => false,
      },
    )
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('permission_required')
  })

  it('maps network failures to http_error', async () => {
    const outcome = await executeHttpRequest(
      { url: 'https://example.com' },
      {
        fetchImpl: (async () => {
          throw new TypeError('Failed to fetch')
        }) as unknown as typeof fetch,
        checkPermission: allowAll,
      },
    )
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('http_error')
  })

  it('returns cancelled for an already aborted task', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchImpl = vi.fn()
    const outcome = await executeHttpRequest(
      { url: 'https://example.com' },
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        checkPermission: allowAll,
        signal: controller.signal,
      },
    )
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('cancelled')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('aborts an in-flight request when the task is cancelled', async () => {
    let rejectRead: (error: unknown) => void = () => {}
    const response = fakeResponse({
      body: {
        getReader: () => ({
          read: () =>
            new Promise((_resolve, reject) => {
              rejectRead = reject
            }),
          cancel: async () => {},
        }),
      },
    })

    const controller = new AbortController()
    const promise = executeHttpRequest(
      { url: 'https://example.com' },
      {
        fetchImpl: (async () => response) as unknown as typeof fetch,
        checkPermission: allowAll,
        signal: controller.signal,
      },
    )

    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    rejectRead(new DOMException('Aborted', 'AbortError'))

    const outcome = await promise
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('cancelled')
  })

  it('sends cookies only when requested', async () => {
    const calls: RequestInit[] = []
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      calls.push(init)
      return fakeResponse({ chunks: [utf8('ok')], headers: { 'content-type': 'text/plain' } })
    }) as unknown as typeof fetch

    await executeHttpRequest(
      { url: 'https://example.com', include_cookie: true },
      { fetchImpl, checkPermission: allowAll },
    )
    await executeHttpRequest(
      { url: 'https://example.com' },
      { fetchImpl, checkPermission: allowAll },
    )

    expect(calls[0]?.credentials).toBe('include')
    expect(calls[1]?.credentials).toBe('omit')
  })
})

describe('text helpers', () => {
  it('respects charset when decoding', () => {
    const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xe9])
    expect(decodeText(latin1, 'text/plain; charset=iso-8859-1')).toBe('café')
  })

  it('filters sensitive response headers', () => {
    const headers = new Headers({
      'set-cookie': 'a=b',
      authorization: 'Bearer x',
      'www-authenticate': 'Basic',
      'content-type': 'text/plain',
    })
    const echoed = echoResponseHeaders(headers)
    expect(echoed['set-cookie']).toBeUndefined()
    expect(echoed.authorization).toBeUndefined()
    expect(echoed['www-authenticate']).toBeUndefined()
    expect(echoed['content-type']).toBe('text/plain')
  })
})

describe('file names', () => {
  it('prefers Content-Disposition and strips unsafe characters', () => {
    expect(suggestedFileName('attachment; filename="../../etc/passwd.pdf"', new URL('https://e.com/x'), 'application/pdf')).toBe(
      '_.._etc_passwd.pdf',
    )
  })

  it('falls back to the URL segment, then to the MIME extension', () => {
    expect(suggestedFileName(null, new URL('https://e.com/files/data.csv'), 'text/csv')).toBe('data.csv')
    expect(suggestedFileName(null, new URL('https://e.com/export'), 'application/pdf')).toBe('export.pdf')
    expect(suggestedFileName(null, new URL('https://e.com/'), 'application/zip')).toMatch(/^download-.*\.zip$/)
  })
})

describe('private hosts', () => {
  it('detects loopback, private and link-local addresses', () => {
    for (const host of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.1.1',
      'localhost',
      'app.localhost',
      '::1',
      '[::1]',
      '::ffff:127.0.0.1',
    ]) {
      expect(isPrivateHostname(host), host).toBe(true)
    }
  })

  it('does not flag public hosts', () => {
    for (const host of ['8.8.8.8', 'example.com', '172.32.0.1', '192.169.0.1', 'api.local']) {
      expect(isPrivateHostname(host), host).toBe(false)
    }
  })
})

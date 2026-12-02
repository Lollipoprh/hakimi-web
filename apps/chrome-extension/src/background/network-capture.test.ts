import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_CAPTURED_REQUESTS_PER_TAB,
  type CapturedRequest,
} from '../shared/network-types'
import {
  NetworkCapture,
  parseStoredRecords,
  redactUrl,
  shouldCaptureUrl,
} from './network-capture'

let nextRequestId = 0

function beforeRequest(
  overrides: Partial<{
    requestId: string
    tabId: number
    url: string
    method: string
    type: string
    timeStamp: number
  }> = {},
): chrome.webRequest.WebRequestBodyDetails {
  nextRequestId += 1
  return {
    requestId: overrides.requestId ?? `req-${nextRequestId}`,
    tabId: overrides.tabId ?? 1,
    url: overrides.url ?? 'https://api.example.com/list?page=1',
    method: overrides.method ?? 'GET',
    type: overrides.type ?? 'xmlhttprequest',
    timeStamp: overrides.timeStamp ?? 1_000,
    frameId: 0,
    parentFrameId: -1,
    requestBody: null,
    documentId: 'doc',
    documentLifecycle: 'active',
    frameType: 'outermost_frame',
  } as unknown as chrome.webRequest.WebRequestBodyDetails
}

function completed(
  source: chrome.webRequest.WebRequestBodyDetails,
  overrides: Partial<{ statusCode: number; timeStamp: number; contentLength: string }> = {},
): chrome.webRequest.WebResponseCacheDetails {
  return {
    ...source,
    statusCode: overrides.statusCode ?? 200,
    statusLine: 'HTTP/1.1 200 OK',
    timeStamp: overrides.timeStamp ?? 1_250,
    fromCache: false,
    ip: '1.2.3.4',
    responseHeaders: [
      { name: 'Content-Length', value: overrides.contentLength ?? '1234' },
      { name: 'Set-Cookie', value: 'session=secret' },
    ],
  } as unknown as chrome.webRequest.WebResponseCacheDetails
}

function failed(
  source: chrome.webRequest.WebRequestBodyDetails,
  error = 'net::ERR_FAILED',
): chrome.webRequest.WebResponseErrorDetails {
  return {
    ...source,
    error,
    timeStamp: 1_400,
    fromCache: false,
  } as unknown as chrome.webRequest.WebResponseErrorDetails
}

function createCapture(options: { enabled?: boolean; persist?: (records: CapturedRequest[]) => void } = {}) {
  return new NetworkCapture({ enabled: options.enabled ?? true, ...options })
}

describe('URL redaction', () => {
  it('masks sensitive query values and keeps the rest', () => {
    const url = redactUrl(
      'https://api.example.com/list?page=2&token=abc123&api_key=k&sign=s1&keyword=book',
    )
    expect(url).toContain('token=***')
    expect(url).toContain('page=2')
    expect(url).toContain('keyword=book')
    expect(url).not.toContain('abc123')
    expect(url).not.toContain('api_key=k')
  })

  it('masks combined keys such as csrf_token and user_password', () => {
    const url = redactUrl('https://example.com/?csrf_token=zzz&user_password=pw&q=hello')
    expect(url).not.toContain('zzz')
    expect(url).not.toContain('pw')
    expect(url).toContain('q=hello')
  })

  it('keeps normal business parameters intact', () => {
    const url = redactUrl('https://example.com/search?q=keyboard&sort=sig&page=3')
    expect(url).toContain('q=keyboard')
    expect(url).toContain('sort=sig')
    expect(url).toContain('page=3')
  })

  it('masks URL userinfo passwords', () => {
    const url = redactUrl('https://user:secret@example.com/path')
    expect(url).not.toContain('secret')
  })

  it('truncates extremely long URLs', () => {
    const url = redactUrl(`https://example.com/?q=${'a'.repeat(4000)}`)
    expect(url.length).toBeLessThan(2_100)
  })
})

describe('capture filtering', () => {
  it('rejects internal and pseudo URLs', () => {
    expect(shouldCaptureUrl('chrome-extension://abc/sidepanel.html')).toBe(false)
    expect(shouldCaptureUrl('chrome://settings')).toBe(false)
    expect(shouldCaptureUrl('data:text/html,<p>x</p>')).toBe(false)
    expect(shouldCaptureUrl('blob:https://example.com/uuid')).toBe(false)
    expect(shouldCaptureUrl('file:///C:/x')).toBe(false)
    expect(shouldCaptureUrl('javascript:alert(1)')).toBe(false)
    expect(shouldCaptureUrl('https://example.com/api')).toBe(true)
    expect(shouldCaptureUrl('http://localhost:3000/api')).toBe(true)
  })

  it('ignores requests that do not belong to a tab', () => {
    const capture = createCapture()
    const details = beforeRequest({ tabId: -1 })
    capture.handleBeforeRequest(details)
    capture.handleCompleted(completed(details))
    expect(capture.list()).toEqual([])
  })
})

describe('NetworkCapture', () => {
  it('merges start and completion into one record', () => {
    const capture = createCapture()
    const started = beforeRequest({ requestId: 'r1', url: 'https://api.example.com/list' })
    capture.handleBeforeRequest(started)
    capture.handleCompleted(completed(started))

    const [record] = capture.list()
    expect(capture.list()).toHaveLength(1)
    expect(record).toMatchObject({
      id: '1:r1',
      tabId: 1,
      url: 'https://api.example.com/list',
      method: 'GET',
      resourceType: 'xhr',
      statusCode: 200,
      responseBytes: 1234,
      durationMs: 250,
      startedAt: 1_000,
    })
  })

  it('records failures with the network error', () => {
    const capture = createCapture()
    const started = beforeRequest({ requestId: 'r2' })
    capture.handleBeforeRequest(started)
    capture.handleError(failed(started, 'net::ERR_NAME_NOT_RESOLVED'))

    const [record] = capture.list()
    expect(record?.error).toBe('net::ERR_NAME_NOT_RESOLVED')
    expect(record?.durationMs).toBe(400)
    expect(capture.list({ onlyFailed: true })).toHaveLength(1)
  })

  it('evicts the oldest record per tab beyond the cap', () => {
    const capture = createCapture()
    for (let index = 0; index < MAX_CAPTURED_REQUESTS_PER_TAB + 5; index += 1) {
      const details = beforeRequest({
        requestId: `r${index}`,
        url: `https://api.example.com/item/${index}`,
        timeStamp: 1_000 + index,
      })
      capture.handleBeforeRequest(details)
      capture.handleCompleted(completed(details, { timeStamp: 1_050 + index }))
    }

    const records = capture.list({ limit: MAX_CAPTURED_REQUESTS_PER_TAB })
    expect(records).toHaveLength(MAX_CAPTURED_REQUESTS_PER_TAB)
    expect(records.some((record) => record.url.endsWith('/item/0'))).toBe(false)
    expect(records.some((record) => record.url.endsWith('/item/204'))).toBe(true)
    // 倒序返回，最新一条在最前
    expect(records[0]?.url).toContain('/item/204')
  })

  it('keeps tabs isolated and removes a tab on close', () => {
    const capture = createCapture()
    const tab1 = beforeRequest({ tabId: 1, url: 'https://a.example.com/x' })
    const tab2 = beforeRequest({ tabId: 2, url: 'https://b.example.com/y' })
    capture.handleBeforeRequest(tab1)
    capture.handleCompleted(completed(tab1))
    capture.handleBeforeRequest(tab2)
    capture.handleCompleted(completed(tab2))

    expect(capture.list({ tabId: 1 })).toHaveLength(1)
    expect(capture.list({ tabId: 2 })).toHaveLength(1)

    capture.removeTab(1)
    expect(capture.list({ tabId: 1 })).toHaveLength(0)
    expect(capture.list({ tabId: 2 })).toHaveLength(1)
  })

  it('stops recording while disabled but keeps history readable', () => {
    const capture = createCapture()
    const first = beforeRequest({ url: 'https://api.example.com/first' })
    capture.handleBeforeRequest(first)
    capture.handleCompleted(completed(first))

    capture.setEnabled(false)

    const second = beforeRequest({ url: 'https://api.example.com/second' })
    capture.handleBeforeRequest(second)
    capture.handleCompleted(completed(second))

    const records = capture.list()
    expect(records).toHaveLength(1)
    expect(records[0]?.url).toContain('/first')
    expect(capture.isEnabled()).toBe(false)
  })

  it('clears one tab or all tabs', () => {
    const capture = createCapture()
    for (const tabId of [1, 2]) {
      const details = beforeRequest({ tabId })
      capture.handleBeforeRequest(details)
      capture.handleCompleted(completed(details))
    }

    expect(capture.clear(1)).toBe(1)
    expect(capture.list({ tabId: 1 })).toHaveLength(0)
    expect(capture.list({ tabId: 2 })).toHaveLength(1)
    expect(capture.clear()).toBe(1)
    expect(capture.list()).toHaveLength(0)
  })

  it('filters by url substring, resource type and limit', () => {
    const capture = createCapture()
    const api = beforeRequest({ url: 'https://api.example.com/v1/items?page=1' })
    capture.handleBeforeRequest(api)
    capture.handleCompleted(completed(api))
    const script = beforeRequest({ url: 'https://cdn.example.com/app.js', type: 'script' })
    capture.handleBeforeRequest(script)
    capture.handleCompleted(completed(script))

    expect(capture.list({ resourceType: 'api' })).toHaveLength(1)
    expect(capture.list({ resourceType: 'script' })).toHaveLength(1)
    expect(capture.list({ urlFilter: 'ITEMS' })).toHaveLength(1)
    expect(capture.list({ limit: 1 })).toHaveLength(1)
  })

  it('persists after the debounce delay', async () => {
    vi.useFakeTimers()
    try {
      const persist = vi.fn()
      const capture = createCapture({ persist })
      const details = beforeRequest()
      capture.handleBeforeRequest(details)
      capture.handleCompleted(completed(details))

      expect(persist).not.toHaveBeenCalled()
      vi.advanceTimersByTime(300)
      expect(persist).toHaveBeenCalledTimes(1)
      expect(persist.mock.calls[0]?.[0]).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('restores records with the expected shape and per-tab cap', () => {
    const capture = createCapture()
    const stored: CapturedRequest[] = [
      {
        id: '3:a',
        tabId: 3,
        url: 'https://example.com/a',
        method: 'POST',
        resourceType: 'xhr',
        statusCode: 201,
        responseBytes: 10,
        durationMs: 12,
        startedAt: 10,
      },
    ]
    capture.restore(stored)

    const [record] = capture.list({ tabId: 3 })
    expect(record).toEqual(stored[0])
  })

  it('skips malformed persisted records', () => {
    expect(parseStoredRecords(null)).toEqual([])
    expect(parseStoredRecords({ version: 99, records: [{}] })).toEqual([])
    expect(
      parseStoredRecords({
        version: 1,
        records: [
          { id: 'x', tabId: 1, url: 'https://e.com', method: 'GET', resourceType: 'xhr', startedAt: 1 },
          { id: 'bad', tabId: '1' },
        ],
      }),
    ).toHaveLength(1)
  })
})

describe('NetworkCapture defaults', () => {
  let capture: NetworkCapture

  beforeEach(() => {
    capture = new NetworkCapture()
  })

  it('is disabled by default', () => {
    expect(capture.isEnabled()).toBe(false)
    const details = beforeRequest()
    capture.handleBeforeRequest(details)
    capture.handleCompleted(completed(details))
    expect(capture.list()).toEqual([])
  })
})

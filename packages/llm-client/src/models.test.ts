import { afterEach, describe, expect, it, vi } from 'vitest'
import { listProviderModels, parseModelList } from './models'

const baseInput = {
  modelsUrl: 'https://api.example.com/v1/models',
  apiKey: 'sk-secret',
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('listProviderModels', () => {
  it('读取标准 OpenAI 列表并带上认证头', async () => {
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse({
          object: 'list',
          data: [
            { id: 'model-a', owned_by: 'vendor' },
            { id: ' model-b ' },
            { id: 'model-a' },
          ],
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await listProviderModels(baseInput)

    expect(result.ok).toBe(true)
    expect(result.code).toBe('ok')
    expect(result.models).toEqual([
      { id: 'model-a', ownedBy: 'vendor' },
      { id: 'model-b' },
    ])

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.example.com/v1/models')
    expect(init?.method).toBe('GET')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-secret')
  })

  it('接受 { models: [] }、裸数组与字符串条目', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ models: ['x', 'y'] })))
    const first = await listProviderModels(baseInput)
    expect(first.models.map((item) => item.id)).toEqual(['x', 'y'])

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(['z'])))
    const second = await listProviderModels(baseInput)
    expect(second.models.map((item) => item.id)).toEqual(['z'])
  })

  it('空列表也算成功，但提示手动填写', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ data: [] })))
    const result = await listProviderModels(baseInput)
    expect(result.ok).toBe(true)
    expect(result.models).toEqual([])
    expect(result.message).toContain('没有返回任何模型')
  })

  it('401 归类为认证失败，且消息里不出现密钥', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { message: 'invalid key' } }, 401)),
    )
    const result = await listProviderModels(baseInput)
    expect(result.ok).toBe(false)
    expect(result.code).toBe('auth')
    expect(result.status).toBe(401)
    expect(result.message).not.toContain('sk-secret')
  })

  it('404 追加「手动填写」提示', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, 404)))
    const result = await listProviderModels(baseInput)
    expect(result.ok).toBe(false)
    expect(result.code).toBe('not_found')
    expect(result.message).toContain('/models')
  })

  it('405 直接提示不支持该接口', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 405 })))
    const result = await listProviderModels(baseInput)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('405')
  })

  it('非 JSON 响应归类为协议错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>nope</html>', { status: 200 })))
    const result = await listProviderModels(baseInput)
    expect(result.ok).toBe(false)
    expect(result.code).toBe('protocol')
  })

  it('外部取消信号终止请求', async () => {
    const controller = new AbortController()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            )
          }),
      ),
    )

    const pending = listProviderModels({ ...baseInput, signal: controller.signal })
    controller.abort()
    const result = await pending
    expect(result.ok).toBe(false)
    expect(result.code).toBe('aborted')
  })
})

describe('parseModelList', () => {
  it('忽略没有可用名字的条目', () => {
    expect(parseModelList({ data: [{ id: '' }, {}, { foo: 1 }, { id: 'ok' }] })).toEqual([
      { id: 'ok' },
    ])
  })

  it('把非数组载荷当作空列表', () => {
    expect(parseModelList(null)).toEqual([])
    expect(parseModelList('nope')).toEqual([])
    expect(parseModelList({ data: 'nope' })).toEqual([])
  })
})

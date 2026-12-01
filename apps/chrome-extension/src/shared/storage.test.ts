import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * 供应商配置的读取与迁移。
 * 早期版本每条配置只有一个 `model` 字段，现在改成 models[] + defaultModel；
 * 这里保证旧记录读出来能自动迁移，且不会把侧边栏推进「有供应商但没模型」的死角。
 */

interface ChromeStore {
  store: Record<string, unknown>
}

function setupChromeMock(initial: Record<string, unknown>): ChromeStore {
  const store: Record<string, unknown> = { ...initial }
  const api = {
    storage: {
      local: {
        get: vi.fn(async (keys: string | string[] | null) => {
          if (keys === null) return { ...store }
          if (typeof keys === 'string') return { [keys]: store[keys] }
          const out: Record<string, unknown> = {}
          for (const k of keys) out[k] = store[k]
          return out
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(store, items)
        }),
        remove: vi.fn(async () => {}),
      },
    },
  }
  vi.stubGlobal('chrome', api)
  return { store }
}

const legacyProvider = {
  id: 'legacy',
  name: '旧供应商',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-legacy',
  model: 'old-model',
  supportsStreaming: true,
  supportsToolCalls: true,
  createdAt: 1,
  updatedAt: 1,
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('loadProviders 迁移', () => {
  it('把单个 model 迁移成模型配置，并丢掉旧字段', async () => {
    setupChromeMock({ providers: [legacyProvider] })
    const { loadProviders } = await import('./storage')

    const [provider] = await loadProviders()

    expect(provider.models.map((item) => item.id)).toEqual(['old-model'])
    expect(provider.defaultModel).toBe('old-model')
    expect('model' in provider).toBe(false)
    expect('supportsStreaming' in provider).toBe(false)
    // 旧的供应商级能力落到模型上
    expect(provider.models[0].supportsStreaming).toBe(true)
    expect(provider.models[0].supportsToolCalls).toBe(true)
  })

  it('旧结构里供应商级的视觉能力与上下文窗口复制给每个模型', async () => {
    setupChromeMock({
      providers: [
        {
          ...legacyProvider,
          model: undefined,
          models: ['a', 'b'],
          supportsVision: true,
          contextWindow: 8192,
        },
      ],
    })
    const { loadProviders } = await import('./storage')

    const [provider] = await loadProviders()

    for (const model of provider.models) {
      expect(model.supportsVision).toBe(true)
      expect(model.contextWindow).toBe(8192)
    }
  })

  it('归一化多模型列表：去空、去重、默认模型落到第一项', async () => {
    setupChromeMock({
      providers: [
        {
          ...legacyProvider,
          model: undefined,
          models: [' b ', '', 'a', 'b'],
          defaultModel: 'missing',
        },
      ],
    })
    const { loadProviders } = await import('./storage')

    const [provider] = await loadProviders()

    expect(provider.models.map((item) => item.id)).toEqual(['b', 'a'])
    expect(provider.defaultModel).toBe('b')
  })

  it('丢弃缺少 id / baseUrl 的脏记录', async () => {
    setupChromeMock({ providers: [{ name: 'x' }, legacyProvider] })
    const { loadProviders } = await import('./storage')
    const providers = await loadProviders()
    expect(providers).toHaveLength(1)
    expect(providers[0].id).toBe('legacy')
  })
})

describe('loadDefaultProvider', () => {
  it('没有模型时返回 null，避免侧边栏用空模型发请求', async () => {
    setupChromeMock({
      providers: [{ ...legacyProvider, model: undefined, models: [] }],
      defaultProviderId: 'legacy',
    })
    const { loadDefaultProvider } = await import('./storage')
    expect(await loadDefaultProvider()).toBeNull()
  })

  it('跳过没有模型的默认供应商，回退到可用的那个', async () => {
    setupChromeMock({
      providers: [
        { ...legacyProvider, id: 'empty', model: undefined, models: [] },
        { ...legacyProvider, id: 'ready', createdAt: 2 },
      ],
      defaultProviderId: 'empty',
    })
    const { loadDefaultProvider } = await import('./storage')

    const provider = await loadDefaultProvider()

    expect(provider?.id).toBe('ready')
  })
})

describe('lastModelByProvider', () => {
  const multiModel = {
    ...legacyProvider,
    model: undefined,
    models: ['a', 'b'],
    defaultModel: 'a',
  }

  async function loadProvider() {
    const { loadProviders } = await import('./storage')
    return (await loadProviders())[0]
  }

  it('没有记录时用 defaultModel', async () => {
    setupChromeMock({ providers: [multiModel] })
    const { resolveInitialModel } = await import('./storage')

    expect(await resolveInitialModel(await loadProvider())).toBe('a')
  })

  it('记住上次选用的模型，下次进入仍用它', async () => {
    setupChromeMock({ providers: [multiModel] })
    const { saveLastModel, resolveInitialModel } = await import('./storage')

    await saveLastModel('legacy', 'b')

    expect(await resolveInitialModel(await loadProvider())).toBe('b')
  })

  it('记录里的模型已不存在时回落到 defaultModel', async () => {
    setupChromeMock({ providers: [multiModel] })
    const { saveLastModel, resolveInitialModel } = await import('./storage')

    await saveLastModel('legacy', 'removed-model')

    expect(await resolveInitialModel(await loadProvider())).toBe('a')
  })

  it('删除供应商时清掉它的记录', async () => {
    const { store } = setupChromeMock({
      providers: [multiModel],
      lastModelByProvider: { legacy: 'b', other: 'x' },
    })
    const { deleteProvider } = await import('./storage')

    await deleteProvider('legacy')

    expect(store.lastModelByProvider).toEqual({ other: 'x' })
  })
})

describe('多模态引用', () => {
  const multimodalProvider = {
    ...legacyProvider,
    id: 'p1',
    model: undefined,
    models: [
      { id: 'vision-model', supportsVision: true },
      { id: 'plain-model' },
    ],
    defaultModel: 'vision-model',
  }

  it('旧结构（只有供应商 id）迁移成该供应商的默认模型', async () => {
    setupChromeMock({
      providers: [multimodalProvider],
      multimodalProviders: { image: 'p1' },
    })
    const { loadMultimodalProviderRefs } = await import('./storage')

    const refs = await loadMultimodalProviderRefs()

    expect(refs.image).toEqual({ providerId: 'p1', model: 'vision-model' })
  })

  it('新结构的供应商 + 模型原样读回', async () => {
    setupChromeMock({
      providers: [multimodalProvider],
      multimodalProviders: { image: { providerId: 'p1', model: 'plain-model' } },
    })
    const { loadMultimodalProviderRefs } = await import('./storage')

    const refs = await loadMultimodalProviderRefs()

    expect(refs.image).toEqual({ providerId: 'p1', model: 'plain-model' })
  })

  it('模型已被删除时收敛为未配置', async () => {
    setupChromeMock({
      providers: [multimodalProvider],
      multimodalProviders: { image: { providerId: 'p1', model: 'gone' } },
    })
    const { loadMultimodalProviderRefs } = await import('./storage')

    const refs = await loadMultimodalProviderRefs()

    expect(refs.image ?? null).toBeNull()
  })

  it('解析出供应商与模型供识别工具使用', async () => {
    setupChromeMock({
      providers: [multimodalProvider],
      multimodalProviders: { image: { providerId: 'p1', model: 'plain-model' } },
    })
    const {
      loadMultimodalProviderRefs,
      loadProviders,
      resolveImageRecognitionTarget,
    } = await import('./storage')

    const [providers, refs] = await Promise.all([
      loadProviders(),
      loadMultimodalProviderRefs(),
    ])
    const target = resolveImageRecognitionTarget(refs, providers)

    expect(target?.provider.id).toBe('p1')
    expect(target?.model.id).toBe('plain-model')
    expect(target?.model.supportsVision).toBe(false)
  })

  it('删除供应商时清掉指向它的引用', async () => {
    const { store } = setupChromeMock({
      providers: [
        multimodalProvider,
        {
          ...multimodalProvider,
          id: 'other',
          name: '另一个',
          models: [{ id: 'x', supportsImageGeneration: true }],
          defaultModel: 'x',
        },
      ],
      defaultProviderId: 'p1',
      multimodalProviders: {
        image: { providerId: 'p1', model: 'vision-model' },
        imageGeneration: { providerId: 'other', model: 'x' },
      },
    })
    const { deleteProvider } = await import('./storage')

    await deleteProvider('p1')

    expect(store.multimodalProviders).toMatchObject({
      image: null,
      imageGeneration: { providerId: 'other', model: 'x' },
    })
  })
})

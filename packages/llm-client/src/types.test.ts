import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CONTEXT_WINDOW,
  createModelConfig,
  findModelConfig,
  normalizeModelConfigs,
  providerCapability,
  resolveDefaultModel,
  type ProviderConfig,
} from './types'

const providerOf = (models: ProviderConfig['models'], defaultModel: string): ProviderConfig => ({
  id: 'p1',
  name: 'p',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'k',
  models,
  defaultModel,
  createdAt: 1,
  updatedAt: 1,
})

describe('createModelConfig', () => {
  it('默认开启流式与 Tool Calls，多模态关闭', () => {
    const model = createModelConfig(' m1 ')
    expect(model).toEqual({
      id: 'm1',
      supportsStreaming: true,
      supportsToolCalls: true,
      supportsVision: false,
      supportsAudio: false,
      supportsImageGeneration: false,
      contextWindow: DEFAULT_CONTEXT_WINDOW,
    })
  })

  it('可以覆盖单个字段', () => {
    expect(createModelConfig('m1', { supportsVision: true }).supportsVision).toBe(true)
  })
})

describe('normalizeModelConfigs', () => {
  it('字符串条目转成完整配置', () => {
    const models = normalizeModelConfigs([' a ', 'b'])
    expect(models.map((item) => item.id)).toEqual(['a', 'b'])
    expect(models[0].supportsToolCalls).toBe(true)
  })

  it('对象条目只读取合法字段，缺失的用 fallback 补', () => {
    const models = normalizeModelConfigs(
      [{ id: 'a', supportsVision: true, contextWindow: 32000, supportsAudio: 'yes' }],
      { supportsAudio: true, supportsImageGeneration: true },
    )
    expect(models[0]).toMatchObject({
      id: 'a',
      supportsVision: true,
      contextWindow: 32000,
      // 非法类型被忽略，回落到 fallback
      supportsAudio: true,
      supportsImageGeneration: true,
    })
  })

  it('丢弃空名字、重复名字和非正数上下文窗口', () => {
    const models = normalizeModelConfigs([
      '',
      '  ',
      'a',
      ' a ',
      { id: 'b', contextWindow: 0 },
      { id: 'c', contextWindow: -1 },
    ])
    expect(models.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(models[1].contextWindow).toBe(DEFAULT_CONTEXT_WINDOW)
    expect(models[2].contextWindow).toBe(DEFAULT_CONTEXT_WINDOW)
  })
})

describe('resolveDefaultModel', () => {
  const models = [createModelConfig('a'), createModelConfig('b')]

  it('候选在列表内就保留', () => {
    expect(resolveDefaultModel(models, 'b')).toBe('b')
  })

  it('候选不在列表内时退到第一项', () => {
    expect(resolveDefaultModel(models, 'c')).toBe('a')
    expect(resolveDefaultModel(models)).toBe('a')
    expect(resolveDefaultModel(models, '  b  ')).toBe('b')
  })

  it('空列表返回空串', () => {
    expect(resolveDefaultModel([], 'a')).toBe('')
  })
})

describe('findModelConfig / providerCapability', () => {
  const vision = createModelConfig('vision', { supportsVision: true })
  const plain = createModelConfig('plain')
  const provider = providerOf([plain, vision], 'vision')

  it('按 id 找到模型', () => {
    expect(findModelConfig(provider.models, 'plain')?.supportsVision).toBe(false)
    expect(findModelConfig(provider.models, 'missing')).toBeUndefined()
  })

  it('能力读的是默认模型的配置', () => {
    expect(providerCapability(provider, 'supportsVision')).toBe(true)
    expect(providerCapability({ ...provider, defaultModel: 'plain' }, 'supportsVision')).toBe(false)
    expect(providerCapability(provider, 'supportsToolCalls')).toBe(true)
  })

  it('默认模型失效时能力全部为 false', () => {
    expect(providerCapability({ ...provider, defaultModel: 'gone' }, 'supportsVision')).toBe(false)
  })
})

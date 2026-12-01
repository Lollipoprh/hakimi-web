import { useMemo, useState } from 'react'
import {
  createModelConfig,
  listProviderModels,
  maskApiKey,
  normalizeModelConfigs,
  parseEndpoint,
  resolveDefaultModel,
  testConnection,
  type ProviderConfig,
  type ProviderDraft,
  type ProviderModelConfig,
  type ProviderModelInfo,
} from 'llm-client'
import { requestOriginPermission } from '../shared/permissions'
import { useI18n } from '../shared/useI18n'
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  Field,
  IconButton,
  Input,
  color,
  fontSize,
  radius,
  space,
} from '../ui'

interface ProviderFormProps {
  /** 传入表示编辑，不传表示新增 */
  initial?: ProviderConfig
  onSubmit: (draft: ProviderDraft) => Promise<void>
  onCancel: () => void
}

interface TestFeedback {
  ok: boolean
  message: string
}

export default function ProviderForm({ initial, onSubmit, onCancel }: ProviderFormProps) {
  const { t } = useI18n()
  const [name, setName] = useState(initial?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? '')
  // 多模型：每项自带能力开关与上下文窗口；空名字的行在提交时丢弃
  const [models, setModels] = useState<ProviderModelConfig[]>(initial?.models ?? [])
  const [defaultModel, setDefaultModel] = useState(initial?.defaultModel ?? '')
  // 展开哪一行的详细配置；按索引存，增删时同步修正
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null)
  const [showKey, setShowKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [testFeedback, setTestFeedback] = useState<TestFeedback | null>(null)
  const [fetchFeedback, setFetchFeedback] = useState<TestFeedback | null>(null)
  // 获取到的模型选择弹窗：只包含还没添加过的模型
  const [picker, setPicker] = useState<ProviderModelInfo[] | null>(null)
  const [pickerSelection, setPickerSelection] = useState<string[]>([])
  const [pickerFilter, setPickerFilter] = useState('')

  // 端点解析结果，用于实时提示最终请求地址
  const parsedEndpoint = baseUrl.trim() ? parseEndpoint(baseUrl) : null
  // 提交/校验用的归一化列表：去掉空行与重复名字
  const validModels = useMemo(() => normalizeModelConfigs(models), [models])
  const effectiveDefaultModel = resolveDefaultModel(validModels, defaultModel)
  const canFetch = baseUrl.trim().length > 0 && apiKey.trim().length > 0

  const pickerMatches = useMemo(() => {
    if (!picker) return []
    const keyword = pickerFilter.trim().toLowerCase()
    if (!keyword) return picker
    return picker.filter((item) => item.id.toLowerCase().includes(keyword))
  }, [picker, pickerFilter])

  function updateModelAt(index: number, patch: Partial<ProviderModelConfig>) {
    setModels((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  function setModelIdAt(index: number, id: string) {
    const previous = models[index]?.id
    updateModelAt(index, { id })
    // 改名时默认模型跟着走，避免默认项指向一个不存在的旧名字
    if (previous !== undefined && defaultModel === previous) setDefaultModel(id)
  }

  function addModel() {
    setModels((prev) => [...prev, createModelConfig('')])
    setExpandedIndex(models.length)
  }

  function removeModel(index: number) {
    const removed = models[index]?.id
    const next = models.filter((_, i) => i !== index)
    setModels(next)
    if (removed !== undefined && defaultModel === removed) {
      setDefaultModel(normalizeModelConfigs(next)[0]?.id ?? '')
    }
    setExpandedIndex((prev) => {
      if (prev === null) return null
      if (prev === index) return null
      return prev > index ? prev - 1 : prev
    })
  }

  function capabilitySummary(model: ProviderModelConfig): string {
    const labels: string[] = []
    if (model.supportsStreaming) labels.push(t('providerForm.capStreaming'))
    if (model.supportsToolCalls) labels.push(t('providerForm.capToolCalls'))
    if (model.supportsVision) labels.push(t('providerForm.capVision'))
    if (model.supportsAudio) labels.push(t('providerForm.capAudio'))
    if (model.supportsImageGeneration) labels.push(t('providerForm.capImageGeneration'))
    return labels.length > 0 ? labels.join(' · ') : t('providerForm.capNone')
  }

  function validateRequired(): string | null {
    if (!name.trim()) return t('providerForm.errName')
    if (!baseUrl.trim()) return t('providerForm.errBaseUrl')
    if (!apiKey.trim()) return t('providerForm.errApiKey')
    if (validModels.length === 0) return t('providerForm.errModels')
    const badWindow = models.some(
      (item) =>
        item.id.trim() !== '' &&
        (!Number.isInteger(item.contextWindow) || item.contextWindow <= 0),
    )
    if (badWindow) return t('providerForm.errContextWindow')
    return null
  }

  // 拉取模型列表：权限申请必须紧贴用户点击，前面不能有其他 await
  async function handleFetchModels() {
    setFetchFeedback(null)
    if (!baseUrl.trim()) {
      setFetchFeedback({ ok: false, message: t('providerForm.errBaseUrl') })
      return
    }
    if (!apiKey.trim()) {
      setFetchFeedback({ ok: false, message: t('providerForm.errApiKey') })
      return
    }

    const parsed = parseEndpoint(baseUrl)
    if (!parsed.ok) {
      setFetchFeedback({ ok: false, message: parsed.error })
      return
    }

    const granted = await requestOriginPermission(parsed.endpoint.originPattern)
    if (!granted) {
      setFetchFeedback({
        ok: false,
        message: t('providerForm.errPermission', { origin: parsed.endpoint.origin }),
      })
      return
    }

    setFetching(true)
    try {
      const result = await listProviderModels({
        modelsUrl: parsed.endpoint.modelsUrl,
        apiKey: apiKey.trim(),
      })
      if (!result.ok) {
        setFetchFeedback({
          ok: false,
          message: t('providerForm.fetchFailed', { message: result.message }),
        })
        return
      }
      if (result.models.length === 0) {
        setFetchFeedback({ ok: false, message: t('providerForm.fetchEmpty') })
        return
      }

      const existing = new Set(validModels.map((item) => item.id))
      const fresh = result.models.filter((item) => !existing.has(item.id))
      if (fresh.length === 0) {
        setFetchFeedback({ ok: false, message: t('providerForm.fetchAllAdded') })
        return
      }

      setFetchFeedback({ ok: true, message: result.message })
      setPicker(fresh)
      setPickerSelection([])
      setPickerFilter('')
    } finally {
      setFetching(false)
    }
  }

  function togglePickerItem(id: string) {
    setPickerSelection((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
  }

  function closePicker() {
    setPicker(null)
    setPickerSelection([])
    setPickerFilter('')
  }

  // 把勾选的模型并入配置；列表原本为空时，第一个并入的模型自动成为默认
  function applyPickerSelection() {
    if (pickerSelection.length === 0) {
      closePicker()
      return
    }
    const merged = [
      ...models.filter((item) => item.id.trim() !== ''),
      ...pickerSelection.map((id) => createModelConfig(id)),
    ]
    if (validModels.length === 0) setDefaultModel(pickerSelection[0])
    setModels(merged)
    closePicker()
  }

  async function handleTest() {
    const missing = validateRequired()
    if (missing) {
      setTestFeedback({ ok: false, message: missing })
      return
    }

    if (!parsedEndpoint || !parsedEndpoint.ok) {
      setTestFeedback({
        ok: false,
        message: parsedEndpoint ? parsedEndpoint.error : t('providerForm.errBaseUrl'),
      })
      return
    }

    // 重要：权限申请必须紧贴用户点击，前面不能有其他 await
    const granted = await requestOriginPermission(parsedEndpoint.endpoint.originPattern)
    if (!granted) {
      setTestFeedback({
        ok: false,
        message: t('providerForm.errPermission', { origin: parsedEndpoint.endpoint.origin }),
      })
      return
    }

    setTesting(true)
    setTestFeedback(null)
    const result = await testConnection({
      chatCompletionsUrl: parsedEndpoint.endpoint.chatCompletionsUrl,
      apiKey: apiKey.trim(),
      model: effectiveDefaultModel,
    })
    setTestFeedback({
      ok: result.ok,
      message: t('providerForm.testResult', {
        message: result.message,
        ms: result.durationMs,
      }),
    })
    setTesting(false)
  }

  async function handleSubmit() {
    const missing = validateRequired()
    if (missing) {
      setFormError(missing)
      return
    }
    if (!parsedEndpoint || !parsedEndpoint.ok) {
      setFormError(parsedEndpoint ? parsedEndpoint.error : t('providerForm.errBaseUrl'))
      return
    }

    setFormError(null)
    setSaving(true)
    try {
      await onSubmit({
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        models: validModels.map((item) => ({
          ...item,
          id: item.id.trim(),
          contextWindow: Math.floor(item.contextWindow),
        })),
        defaultModel: effectiveDefaultModel,
      })
    } finally {
      setSaving(false)
    }
  }

  const selectedCount = pickerSelection.length

  return (
    <Card
      title={initial ? t('providerForm.editTitle') : t('providerForm.newTitle')}
      style={{ marginTop: space.xl }}
    >
      <div style={{ marginTop: space.xl }}>
        <Field label={t('providerForm.nameLabel')}>
          <Input
            value={name}
            placeholder={t('providerForm.namePlaceholder')}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>

        <Field
          label="Base URL"
          hint={
            <>
              {t('providerForm.baseUrlHint')}
              {parsedEndpoint && (
                <span
                  style={{
                    display: 'block',
                    marginTop: space.xs,
                    color: parsedEndpoint.ok ? color.textMuted : color.danger,
                  }}
                >
                  {parsedEndpoint.ok
                    ? t('providerForm.resolvedUrl', {
                        url: parsedEndpoint.endpoint.chatCompletionsUrl,
                      })
                    : parsedEndpoint.error}
                </span>
              )}
            </>
          }
        >
          <Input
            value={baseUrl}
            placeholder="https://api.your-provider.com/v1"
            spellCheck={false}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </Field>

        <Field
          label="API Key"
          htmlFor="provider-api-key"
          hint={
            apiKey.trim() && !showKey
              ? t('providerForm.apiKeyHint', { masked: maskApiKey(apiKey) })
              : undefined
          }
        >
          <div style={{ display: 'flex', gap: space.md }}>
            <Input
              id="provider-api-key"
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              placeholder={t('providerForm.apiKeyPlaceholder')}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setApiKey(event.target.value)}
            />
            <Button
              variant="secondary"
              style={{ whiteSpace: 'nowrap' }}
              onClick={() => setShowKey((value) => !value)}
            >
              {showKey ? t('providerForm.hideKey') : t('providerForm.showKey')}
            </Button>
          </div>
        </Field>

        <Field label={t('providerForm.modelsLabel')} hint={t('providerForm.modelsHint')}>
          <div>
            <div
              style={{
                border: `1px solid ${color.border}`,
                borderRadius: radius.md,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: space.sm,
                  padding: `6px ${space.md}px`,
                  background: color.surfaceSubtle,
                  fontSize: fontSize.xs,
                  color: color.textMuted,
                  userSelect: 'none',
                }}
              >
                <span style={{ width: 24, flexShrink: 0 }} aria-hidden="true" />
                <span style={{ flex: 1, minWidth: 0 }}>{t('providerForm.colModel')}</span>
                <span style={{ width: 112, flexShrink: 0 }}>{t('providerForm.colDefault')}</span>
                <span style={{ flex: '0 0 150px' }}>{t('providerForm.colCapabilities')}</span>
                <span style={{ width: 48, flexShrink: 0 }} aria-hidden="true" />
              </div>

              {models.length === 0 && (
                <p
                  style={{
                    margin: 0,
                    padding: space.md,
                    fontSize: fontSize.sm,
                    color: color.textMuted,
                  }}
                >
                  {t('providerForm.modelsEmpty')}
                </p>
              )}

              {models.map((model, index) => {
                const trimmed = model.id.trim()
                const isDefault = trimmed !== '' && trimmed === effectiveDefaultModel
                const expanded = expandedIndex === index
                return (
                  <div key={index} style={{ borderTop: `1px solid ${color.borderMuted}` }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: space.sm,
                        padding: `6px ${space.md}px`,
                        background: expanded ? color.surfaceSubtle : undefined,
                      }}
                    >
                      <IconButton
                        icon={expanded ? 'chevron-down' : 'chevron-right'}
                        label={t('providerForm.modelConfigToggleFor', {
                          model: trimmed || t('providerForm.modelUnnamed'),
                        })}
                        size="xs"
                        active={expanded}
                        aria-expanded={expanded}
                        onClick={() => setExpandedIndex(expanded ? null : index)}
                        style={{ flexShrink: 0, color: color.textMuted }}
                      />
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          fontSize: fontSize.md,
                          color: trimmed ? color.text : color.textFaint,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {trimmed || t('providerForm.modelUnnamed')}
                      </span>
                      <span style={{ width: 112, flexShrink: 0 }}>
                        {isDefault ? (
                          <Badge>{t('providerForm.modelDefault')}</Badge>
                        ) : (
                          <Button
                            variant="text"
                            size="xs"
                            disabled={trimmed === ''}
                            onClick={() => setDefaultModel(model.id)}
                          >
                            {t('providerForm.setModelDefault')}
                          </Button>
                        )}
                      </span>
                      <span
                        style={{
                          flex: '0 0 150px',
                          fontSize: fontSize.xs,
                          color: color.textMuted,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={capabilitySummary(model)}
                      >
                        {capabilitySummary(model)}
                      </span>
                      <span style={{ width: 48, flexShrink: 0 }}>
                        <IconButton
                          icon="trash"
                          label={t('providerForm.removeModelOf', {
                            model: trimmed || t('providerForm.modelUnnamed'),
                          })}
                          size="xs"
                          onClick={() => removeModel(index)}
                          style={{ color: color.textMuted }}
                        />
                      </span>
                    </div>

                    {expanded && (
                      <div
                        style={{
                          padding: `${space.md}px ${space.lg}px`,
                          background: color.surfaceSubtle,
                          borderTop: `1px solid ${color.borderMuted}`,
                        }}
                      >
                        <Field label={t('providerForm.modelNameLabel')}>
                          <Input
                            value={model.id}
                            aria-label={t('providerForm.modelNameLabel')}
                            placeholder={t('providerForm.modelPlaceholder')}
                            spellCheck={false}
                            onChange={(event) => setModelIdAt(index, event.target.value)}
                          />
                        </Field>
                        <Field
                          label={t('providerForm.contextWindowLabel')}
                          hint={t('providerForm.contextWindowHint')}
                        >
                          <Input
                            type="number"
                            min={1}
                            step={1}
                            value={
                              Number.isFinite(model.contextWindow)
                                ? String(model.contextWindow)
                                : ''
                            }
                            onChange={(event) =>
                              updateModelAt(index, {
                                contextWindow:
                                  event.target.value === ''
                                    ? Number.NaN
                                    : Number(event.target.value),
                              })
                            }
                          />
                        </Field>
                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: `${space.md}px ${space.xl}px`,
                          }}
                        >
                          <Checkbox
                            size="sm"
                            checked={model.supportsStreaming}
                            onChange={(event) =>
                              updateModelAt(index, { supportsStreaming: event.target.checked })
                            }
                            label={t('providerForm.capStreaming')}
                          />
                          <Checkbox
                            size="sm"
                            checked={model.supportsToolCalls}
                            onChange={(event) =>
                              updateModelAt(index, { supportsToolCalls: event.target.checked })
                            }
                            label={t('providerForm.capToolCalls')}
                          />
                          <Checkbox
                            size="sm"
                            checked={model.supportsVision}
                            onChange={(event) =>
                              updateModelAt(index, { supportsVision: event.target.checked })
                            }
                            label={t('providerForm.capVision')}
                          />
                          <Checkbox
                            size="sm"
                            checked={model.supportsAudio}
                            onChange={(event) =>
                              updateModelAt(index, { supportsAudio: event.target.checked })
                            }
                            label={t('providerForm.capAudio')}
                          />
                          <Checkbox
                            size="sm"
                            checked={model.supportsImageGeneration}
                            onChange={(event) =>
                              updateModelAt(index, {
                                supportsImageGeneration: event.target.checked,
                              })
                            }
                            label={t('providerForm.capImageGeneration')}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <div style={{ display: 'flex', gap: space.md, flexWrap: 'wrap', marginTop: space.md }}>
              <Button variant="secondary" size="sm" onClick={addModel}>
                {t('providerForm.addModel')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                loading={fetching}
                loadingText={t('providerForm.fetchingModels')}
                disabled={!canFetch}
                title={canFetch ? undefined : t('providerForm.fetchModelsHint')}
                onClick={() => void handleFetchModels()}
              >
                {t('providerForm.fetchModels')}
              </Button>
            </div>

            {!canFetch && (
              <p style={{ margin: '6px 0 0', fontSize: fontSize.sm, color: color.textMuted }}>
                {t('providerForm.fetchModelsHint')}
              </p>
            )}

            {fetchFeedback && (
              <Alert tone={fetchFeedback.ok ? 'success' : 'error'} style={{ marginTop: space.md }}>
                {fetchFeedback.message}
              </Alert>
            )}
          </div>
        </Field>

        {formError && (
          <Alert tone="error" style={{ marginBottom: space.xl }}>
            {formError}
          </Alert>
        )}

        {testFeedback && (
          <Alert
            tone={testFeedback.ok ? 'success' : 'error'}
            style={{ marginTop: space.xs, marginBottom: space.xl }}
          >
            {testFeedback.message}
          </Alert>
        )}

        <div style={{ display: 'flex', gap: space.md, marginTop: space.xs }}>
          <Button
            variant="primary"
            loading={saving}
            loadingText={t('providerForm.saving')}
            disabled={testing}
            onClick={() => void handleSubmit()}
          >
            {t('common.save')}
          </Button>
          <Button
            variant="secondary"
            loading={testing}
            loadingText={t('providerForm.testing')}
            disabled={saving}
            onClick={() => void handleTest()}
          >
            {t('providerForm.test')}
          </Button>
          <Button variant="danger" disabled={saving} onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        </div>
      </div>

      <Dialog
        open={picker !== null}
        title={t('providerForm.modelsDialogTitle')}
        closeLabel={t('common.close')}
        width={460}
        onClose={closePicker}
        footer={
          <>
            <Button variant="secondary" onClick={closePicker}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" disabled={selectedCount === 0} onClick={applyPickerSelection}>
              {t('providerForm.modelsDialogAdd', { count: selectedCount })}
            </Button>
          </>
        }
      >
        <p style={{ margin: `0 0 ${space.md}px`, fontSize: fontSize.sm, color: color.textMuted }}>
          {t('providerForm.modelsDialogHint')}
        </p>

        <Input
          value={pickerFilter}
          placeholder={t('providerForm.modelsDialogSearch')}
          spellCheck={false}
          onChange={(event) => setPickerFilter(event.target.value)}
        />

        <div
          style={{
            display: 'flex',
            gap: space.md,
            margin: `${space.md}px 0 ${space.sm}px`,
          }}
        >
          <Button
            variant="text"
            size="sm"
            onClick={() => setPickerSelection(pickerMatches.map((item) => item.id))}
          >
            {t('providerForm.modelsDialogSelectAll')}
          </Button>
          <Button variant="text" size="sm" onClick={() => setPickerSelection([])}>
            {t('providerForm.modelsDialogClear')}
          </Button>
          <span
            style={{
              marginLeft: 'auto',
              alignSelf: 'center',
              fontSize: fontSize.xs,
              color: color.textFaint,
            }}
          >
            {t('providerForm.modelsDialogCount', { count: selectedCount })}
          </span>
        </div>

        <div
          style={{
            maxHeight: 300,
            overflowY: 'auto',
            border: `1px solid ${color.border}`,
            borderRadius: radius.md,
            padding: space.sm,
            background: color.surfaceSubtle,
          }}
        >
          {pickerMatches.length === 0 ? (
            <p style={{ margin: 0, fontSize: fontSize.sm, color: color.textMuted }}>
              {t('providerForm.modelsDialogNoMatch')}
            </p>
          ) : (
            pickerMatches.map((item) => (
              <Checkbox
                key={item.id}
                size="sm"
                checked={pickerSelection.includes(item.id)}
                label={item.ownedBy ? `${item.id} · ${item.ownedBy}` : item.id}
                labelStyle={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                style={{ padding: '3px 2px' }}
                onChange={() => togglePickerItem(item.id)}
              />
            ))
          )}
        </div>
      </Dialog>
    </Card>
  )
}

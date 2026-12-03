import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBrowserTransport } from './browser-transport'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('browser transport drag_element', () => {
  it('maps the action and preserves the bound tab and arguments', async () => {
    const sendMessage = vi.fn(async () => ({ ok: true, data: { accepted: true } }))
    vi.stubGlobal('chrome', { runtime: { sendMessage } })
    const transport = createBrowserTransport(42)
    const args = { sourceRef: 'ref-source', targetRef: 'ref-target', mode: 'html5' }

    const response = await transport.send({ action: 'drag_element', args })

    expect(sendMessage).toHaveBeenCalledWith({
      type: 'browser-tools:drag_element',
      payload: { args, tabId: 42 },
    })
    expect(response).toEqual({ ok: true, data: { accepted: true } })
  })
})

// 区域截图遮罩。
//
// 这个函数会被 chrome.scripting.executeScript 序列化后注入页面，
// 因此必须完全自包含：不能引用模块作用域的变量、常量或类型。
// 它只负责让用户框选，选完把结果广播回扩展页面；
// 真正的截图与裁剪由 Service Worker / Side Panel 完成。

export function startRegionOverlay(
  requestId: string,
  hint: string,
  resultType: string,
): { started: boolean } {
  const scope = window as Window & {
    __webChatHelperRegionCleanup?: () => void
  }
  scope.__webChatHelperRegionCleanup?.()
  document.querySelectorAll('[data-web-chat-helper-region]').forEach((node) => node.remove())

  const host = document.createElement('div')
  host.setAttribute('data-web-chat-helper-region', '')
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:auto;'
  const shadow = host.attachShadow({ mode: 'closed' })

  // 用 <dialog> 进入 top layer：即使页面自身有 transform、z-index 或顶层弹层，
  // 遮罩也能盖在页面内容之上，避免“注入成功但看不见”。
  const root = document.createElement('dialog')
  root.style.cssText =
    'position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;' +
    'margin:0;padding:0;border:none;background:transparent;overflow:hidden;cursor:crosshair;touch-action:none;'

  const mask = document.createElement('div')
  mask.style.cssText =
    'position:fixed;inset:0;background:rgba(15,23,42,0.38);pointer-events:none;'

  const selection = document.createElement('div')
  selection.style.cssText =
    'position:fixed;display:none;border:1px solid #3b82f6;background:rgba(255,255,255,0.06);' +
    'box-shadow:0 0 0 9999px rgba(15,23,42,0.42);pointer-events:none;'

  const label = document.createElement('div')
  label.textContent = hint
  label.style.cssText =
    'position:fixed;top:16px;left:50%;transform:translateX(-50%);padding:7px 12px;' +
    'border-radius:999px;background:rgba(15,23,42,0.86);color:#f8fafc;' +
    'font:12px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;white-space:nowrap;pointer-events:none;'

  const size = document.createElement('div')
  size.style.cssText =
    'position:fixed;display:none;padding:3px 6px;border-radius:4px;' +
    'background:rgba(15,23,42,0.86);color:#f8fafc;' +
    'font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;pointer-events:none;'

  root.append(mask, selection, size, label)
  shadow.append(root)
  document.documentElement.append(host)
  // 个别页面会清理未知的顶层节点；一旦被移除就重新挂回去
  const keepAlive = new MutationObserver(() => {
    if (host.isConnected) return
    document.documentElement.append(host)
    try {
      root.close()
      root.showModal()
    } catch {
      root.setAttribute('open', '')
    }
  })
  keepAlive.observe(document.documentElement, { childList: true })
  try {
    root.showModal()
    root.tabIndex = -1
    root.focus({ preventScroll: true })
  } catch {
    // showModal 极少失败；失败时退回普通 fixed 遮罩
    root.setAttribute('open', '')
    host.tabIndex = -1
    host.focus({ preventScroll: true })
  }

  let startX = 0
  let startY = 0
  let dragging = false
  let done = false

  function clamp(value: number, max: number): number {
    return Math.min(max, Math.max(0, value))
  }

  function currentRect(clientX: number, clientY: number): {
    x: number
    y: number
    width: number
    height: number
  } {
    const x = clamp(Math.min(startX, clientX), window.innerWidth)
    const y = clamp(Math.min(startY, clientY), window.innerHeight)
    const right = clamp(Math.max(startX, clientX), window.innerWidth)
    const bottom = clamp(Math.max(startY, clientY), window.innerHeight)
    return { x, y, width: right - x, height: bottom - y }
  }

  function paint(rect: { x: number; y: number; width: number; height: number }): void {
    mask.style.display = 'none'
    selection.style.display = 'block'
    selection.style.left = `${rect.x}px`
    selection.style.top = `${rect.y}px`
    selection.style.width = `${rect.width}px`
    selection.style.height = `${rect.height}px`
    size.style.display = rect.width >= 6 && rect.height >= 6 ? 'block' : 'none'
    size.textContent = `${Math.round(rect.width)} × ${Math.round(rect.height)}`
    size.style.left = `${Math.min(window.innerWidth - 80, rect.x)}px`
    size.style.top = `${Math.max(4, rect.y - 22)}px`
  }

  function dispose(): void {
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('pointermove', onPointerMove, true)
    window.removeEventListener('pointerup', onPointerUp, true)
    window.removeEventListener('pointercancel', onPointerCancel, true)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('wheel', preventScroll, { capture: true })
    window.removeEventListener('touchmove', preventScroll, { capture: true })
    window.removeEventListener('pagehide', onPageHide)
    root.removeEventListener('cancel', onDialogCancel)
    keepAlive.disconnect()
    try {
      root.close()
    } catch {
      // ignore
    }
    host.remove()
    if (scope.__webChatHelperRegionCleanup === dispose) {
      scope.__webChatHelperRegionCleanup = undefined
    }
  }

  function finish(rect: { x: number; y: number; width: number; height: number } | null): void {
    if (done) return
    done = true
    const dpr = window.devicePixelRatio || 1
    dispose()

    const payload = rect
      ? { requestId, cancelled: false, rect, dpr }
      : { requestId, cancelled: true }

    // 等两帧 + 一小段延迟，确保遮罩消失、页面完成重绘后再截图
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.setTimeout(() => {
          void chrome.runtime.sendMessage({ type: resultType, payload }).catch(() => undefined)
        }, 60)
      })
    })
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    dragging = true
    startX = clamp(event.clientX, window.innerWidth)
    startY = clamp(event.clientY, window.innerHeight)
    paint(currentRect(startX, startY))
  }

  function onPointerMove(event: PointerEvent): void {
    if (!dragging) return
    event.preventDefault()
    event.stopPropagation()
    paint(currentRect(event.clientX, event.clientY))
  }

  function onPointerUp(event: PointerEvent): void {
    if (!dragging) return
    event.preventDefault()
    event.stopPropagation()
    dragging = false
    const rect = currentRect(event.clientX, event.clientY)
    if (rect.width >= 6 && rect.height >= 6) {
      finish(rect)
      return
    }
    mask.style.display = 'block'
    selection.style.display = 'none'
    size.style.display = 'none'
  }

  function onPointerCancel(): void {
    if (!dragging) return
    dragging = false
    mask.style.display = 'block'
    selection.style.display = 'none'
    size.style.display = 'none'
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      finish(null)
      return
    }
    // 选择期间锁定滚动，避免截到的画面与矩形错位
    if (
      [' ', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(
        event.key,
      )
    ) {
      event.preventDefault()
    }
  }

  function preventScroll(event: Event): void {
    event.preventDefault()
  }

  function onPageHide(): void {
    dispose()
  }

  function onDialogCancel(event: Event): void {
    event.preventDefault()
    finish(null)
  }

  scope.__webChatHelperRegionCleanup = dispose
  root.addEventListener('cancel', onDialogCancel)
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('pointermove', onPointerMove, true)
  window.addEventListener('pointerup', onPointerUp, true)
  window.addEventListener('pointercancel', onPointerCancel, true)
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('wheel', preventScroll, { capture: true, passive: false })
  window.addEventListener('touchmove', preventScroll, { capture: true, passive: false })
  window.addEventListener('pagehide', onPageHide, { once: true })

  return { started: true }
}

// 通过 chrome.scripting.executeScript({ func }) 注入页面读取选区。
// 整个函数会被序列化后送进页面上下文，因此必须自包含，不能引用模块作用域变量。

export interface SelectionSnapshot {
  text: string
  imageUrls: string[]
}

export function readSelection(): SelectionSnapshot {
  try {
    const selection = window.getSelection()
    if (!selection) return { text: '', imageUrls: [] }

    const imageUrls = new Set<string>()
    for (let index = 0; index < selection.rangeCount; index += 1) {
      const fragment = selection.getRangeAt(index).cloneContents()
      // 用临时容器遍历选中范围内的 <img>，不把内容插入页面
      const container = document.createElement('div')
      container.appendChild(fragment)
      container.querySelectorAll('img').forEach((image) => {
        const src = image.currentSrc || image.src
        if (src && /^https?:\/\//i.test(src)) imageUrls.add(src)
      })
    }

    return { text: selection.toString(), imageUrls: [...imageUrls] }
  } catch {
    return { text: '', imageUrls: [] }
  }
}

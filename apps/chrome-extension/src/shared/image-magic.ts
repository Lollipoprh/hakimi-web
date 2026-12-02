// 图片文件头识别（纯函数）。
// 页面与网络上的 Content-Type 由服务器决定，不可信；图片格式一律以魔数为准。

interface ImageSignature {
  mime: string
  test: (bytes: Uint8Array) => boolean
}

const IMAGE_SIGNATURES: readonly ImageSignature[] = [
  {
    mime: 'image/jpeg',
    test: (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  },
  {
    mime: 'image/png',
    test: (bytes) =>
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
  },
  {
    mime: 'image/gif',
    test: (bytes) => bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46,
  },
  {
    mime: 'image/webp',
    test: (bytes) =>
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50,
  },
]

/** 返回识别出的 MIME；不是受支持的图片格式时返回 null */
export function sniffImageMime(bytes: Uint8Array): string | null {
  for (const entry of IMAGE_SIGNATURES) {
    if (bytes.length >= 12 && entry.test(bytes)) return entry.mime
  }
  return null
}

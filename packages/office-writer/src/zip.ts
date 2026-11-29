// OOXML 包读写：解包前按解析包同一套上限校验，写回时保持条目顺序。
import { unzipSync, zipSync } from 'fflate'
import { DEFAULT_OFFICE_LIMITS, type OfficeLimits } from 'office-parser'
import { OfficeWriteError } from './errors'

export interface UnzippedOffice {
  files: Record<string, Uint8Array>
  /** 原始 zip 条目顺序，写回时按它排列 */
  order: string[]
}

function limitError(what: string, actual: number, maximum: number, entry?: string): OfficeWriteError {
  return new OfficeWriteError(
    'zip_limit',
    `ZIP ${what} limit exceeded`,
    `${what}: actual ${actual}, maximum ${maximum}${entry ? `; entry ${entry}` : ''}`,
  )
}

export function unzipOffice(
  bytes: Uint8Array,
  limits: OfficeLimits = DEFAULT_OFFICE_LIMITS,
): UnzippedOffice {
  const order: string[] = []
  let total = 0
  try {
    unzipSync(bytes, {
      filter: (file) => {
        order.push(file.name)
        if (order.length > limits.maxZipEntries) {
          throw limitError('entries', order.length, limits.maxZipEntries)
        }
        if (!Number.isSafeInteger(file.originalSize) || file.originalSize < 0) {
          throw new OfficeWriteError('invalid_file', 'ZIP entry has an invalid size', file.name)
        }
        if (file.originalSize > limits.maxZipEntryBytes) {
          throw limitError('entry bytes', file.originalSize, limits.maxZipEntryBytes, file.name)
        }
        total += file.originalSize
        if (total > limits.maxZipTotalBytes) {
          throw limitError('total bytes', total, limits.maxZipTotalBytes)
        }
        if (file.originalSize > limits.maxZipCompressionRatio * Math.max(1, file.size)) {
          throw limitError('compression ratio', file.originalSize / Math.max(1, file.size), limits.maxZipCompressionRatio, file.name)
        }
        if (file.name === 'word/document.xml' && file.originalSize > limits.maxDocumentXmlBytes) {
          throw limitError('document xml bytes', file.originalSize, limits.maxDocumentXmlBytes, file.name)
        }
        return false
      },
    })
  } catch (error) {
    if (error instanceof OfficeWriteError) throw error
    throw new OfficeWriteError(
      'invalid_file',
      `Unable to read ZIP archive: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const files = unzipSync(bytes)
  let actual = 0
  for (const [name, data] of Object.entries(files)) {
    actual += data.byteLength
    if (actual > limits.maxZipTotalBytes) {
      throw limitError('total bytes', actual, limits.maxZipTotalBytes)
    }
    if (data.byteLength > limits.maxZipEntryBytes) {
      throw limitError('entry bytes', data.byteLength, limits.maxZipEntryBytes, name)
    }
  }
  return { files, order }
}

/** 按给定顺序重新打包；未列在 order 中的条目排在最后，避免丢条目。 */
export function zipOffice(files: Record<string, Uint8Array>, order: string[]): Uint8Array {
  const ordered: Record<string, Uint8Array> = {}
  for (const name of order) {
    const data = files[name]
    if (data) ordered[name] = data
  }
  for (const [name, data] of Object.entries(files)) {
    if (!(name in ordered)) ordered[name] = data
  }
  return zipSync(ordered, { level: 6 })
}

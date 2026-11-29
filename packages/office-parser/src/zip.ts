import { unzipSync } from 'fflate'
import type { UnzipFileInfo } from 'fflate'
import { OfficeParseError, asOfficeParseError } from './errors'
import type { OfficeLimits } from './limits'

export const DOCX_ZIP_WHITELIST = [
  'word/document.xml',
  'word/styles.xml',
  'word/numbering.xml',
  'word/_rels/document.xml.rels',
  'docProps/core.xml',
  'docProps/app.xml',
] as const

export type DocxZipEntry = (typeof DOCX_ZIP_WHITELIST)[number]

export interface DocxArchive {
  files: Partial<Record<DocxZipEntry, Uint8Array>>
  entryNames: string[]
}

function zipLimit(
  limit: 'entries' | 'entry_bytes' | 'total_bytes' | 'compression_ratio' | 'document_xml_bytes',
  actual: number,
  maximum: number,
  entry?: string,
): OfficeParseError {
  return new OfficeParseError(
    'zip_limit',
    `ZIP ${limit} limit exceeded`,
    `${limit}: actual ${actual}, maximum ${maximum}${entry ? `; entry ${entry}` : ''}`,
  )
}

export function inspectZip(bytes: Uint8Array, limits: OfficeLimits): UnzipFileInfo[] {
  const entries: UnzipFileInfo[] = []
  let totalBytes = 0
  try {
    unzipSync(bytes, {
      filter: (file) => {
        entries.push(file)
        if (entries.length > limits.maxZipEntries) {
          throw zipLimit('entries', entries.length, limits.maxZipEntries)
        }
        if (!Number.isSafeInteger(file.originalSize) || file.originalSize < 0) {
          throw new OfficeParseError('invalid_file', 'ZIP entry has an invalid size', file.name)
        }
        if (file.originalSize > limits.maxZipEntryBytes) {
          throw zipLimit('entry_bytes', file.originalSize, limits.maxZipEntryBytes, file.name)
        }
        totalBytes += file.originalSize
        if (totalBytes > limits.maxZipTotalBytes) {
          throw zipLimit('total_bytes', totalBytes, limits.maxZipTotalBytes)
        }
        if (file.originalSize > limits.maxZipCompressionRatio * Math.max(1, file.size)) {
          throw zipLimit(
            'compression_ratio',
            file.originalSize / Math.max(1, file.size),
            limits.maxZipCompressionRatio,
            file.name,
          )
        }
        if (
          file.name === 'word/document.xml' &&
          file.originalSize > limits.maxDocumentXmlBytes
        ) {
          throw zipLimit(
            'document_xml_bytes',
            file.originalSize,
            limits.maxDocumentXmlBytes,
            file.name,
          )
        }
        return false
      },
    })
  } catch (error) {
    throw asOfficeParseError(error, 'Invalid ZIP archive')
  }
  return entries
}

export function readDocxArchive(bytes: Uint8Array, limits: OfficeLimits): DocxArchive {
  const entries = inspectZip(bytes, limits)
  const whitelist = new Set<string>(DOCX_ZIP_WHITELIST)
  let files: Partial<Record<DocxZipEntry, Uint8Array>>
  try {
    files = unzipSync(bytes, {
      filter: (file) => whitelist.has(file.name),
    })
  } catch (error) {
    throw asOfficeParseError(error, 'Unable to decompress DOCX')
  }

  let actualTotalBytes = 0
  for (const [name, data] of Object.entries(files)) {
    const declared = entries.find((entry) => entry.name === name)
    actualTotalBytes += data.byteLength
    if (actualTotalBytes > limits.maxZipTotalBytes) {
      throw zipLimit('total_bytes', actualTotalBytes, limits.maxZipTotalBytes)
    }
    if (
      declared &&
      data.byteLength > limits.maxZipCompressionRatio * Math.max(1, declared.size)
    ) {
      throw zipLimit(
        'compression_ratio',
        data.byteLength / Math.max(1, declared.size),
        limits.maxZipCompressionRatio,
        name,
      )
    }
    if (declared && data.byteLength !== declared.originalSize) {
      throw new OfficeParseError(
        'invalid_file',
        'ZIP entry size does not match its directory',
        `${name}: actual ${data.byteLength}, expected ${declared.originalSize}`,
      )
    }
    if (data.byteLength > limits.maxZipEntryBytes) {
      throw zipLimit('entry_bytes', data.byteLength, limits.maxZipEntryBytes, name)
    }
    if (name === 'word/document.xml' && data.byteLength > limits.maxDocumentXmlBytes) {
      throw zipLimit(
        'document_xml_bytes',
        data.byteLength,
        limits.maxDocumentXmlBytes,
        name,
      )
    }
  }

  return {
    files,
    entryNames: entries.map((entry) => entry.name),
  }
}

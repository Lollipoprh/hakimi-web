import type { OfficeFormat } from './model'

const MIB = 1024 * 1024

export const MAX_OFFICE_FILE_BYTES = 25 * MIB

export const OFFICE_SIZE_LIMITS: Readonly<Record<OfficeFormat, number>> = Object.freeze({
  docx: 25 * MIB,
  doc: 25 * MIB,
  xlsx: 10 * MIB,
  xls: 10 * MIB,
})

export interface OfficeLimits {
  maxFileBytes: Readonly<Record<OfficeFormat, number>>
  maxTextChars: number
  maxZipEntries: number
  maxZipEntryBytes: number
  maxZipTotalBytes: number
  maxZipCompressionRatio: number
  maxDocumentXmlBytes: number
}

export const DEFAULT_OFFICE_LIMITS: Readonly<OfficeLimits> = Object.freeze({
  maxFileBytes: OFFICE_SIZE_LIMITS,
  maxTextChars: 2_000_000,
  maxZipEntries: 4096,
  maxZipEntryBytes: 64 * MIB,
  maxZipTotalBytes: 150 * MIB,
  maxZipCompressionRatio: 100,
  maxDocumentXmlBytes: 20 * MIB,
})

export function resolveOfficeLimits(limits?: Partial<OfficeLimits>): OfficeLimits {
  return {
    ...DEFAULT_OFFICE_LIMITS,
    ...limits,
    maxFileBytes: limits?.maxFileBytes ?? OFFICE_SIZE_LIMITS,
  }
}

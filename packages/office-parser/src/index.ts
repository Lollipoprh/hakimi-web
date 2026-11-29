import { parseDoc } from './doc'
import { getDocumentBlockStarts } from './document'
import { parseDocx } from './docx'
import { OfficeParseError, asOfficeParseError } from './errors'
import { resolveOfficeLimits } from './limits'
import type { OfficeLimits } from './limits'
import type { ParsedOffice } from './model'
import { parseWorkbook, readSheetRange } from './sheet'
import { detectFormat, FILE_SIGNATURES } from './sniff'

export interface ParseOptions {
  limits?: Partial<OfficeLimits>
  signal?: AbortSignal
}

export async function parseOfficeFile(
  input: { name: string; bytes: Uint8Array },
  options: ParseOptions = {},
): Promise<ParsedOffice> {
  const { bytes, name } = input
  if (options.signal?.aborted) throw new OfficeParseError('aborted', 'Office parsing was aborted')
  const detected = detectFormat(bytes)
  if (detected.kind === 'encrypted') {
    throw new OfficeParseError('encrypted', 'Office file is password-protected', detected.container)
  }
  if (detected.kind === 'unsupported') {
    throw new OfficeParseError('unsupported_format', 'Unsupported Office file format', detected.reason)
  }

  const limits = resolveOfficeLimits(options.limits)
  const maximum = limits.maxFileBytes[detected.kind]
  if (bytes.byteLength > maximum) {
    throw new OfficeParseError(
      'file_too_large',
      'Office file exceeds its size limit',
      `${detected.kind}: ${bytes.byteLength} bytes; maximum ${maximum}`,
    )
  }
  const lowerName = name.toLowerCase()
  try {
    if (detected.kind === 'docx') {
      return await parseDocx(bytes, limits, options.signal, lowerName.endsWith('.docm'))
    }
    if (detected.kind === 'doc') return parseDoc(bytes, limits, options.signal)
    return await parseWorkbook(bytes, detected.kind, options.signal, lowerName.endsWith('.xlsm'))
  } catch (error) {
    throw asOfficeParseError(error, 'Unable to parse Office file')
  }
}

export { detectFormat, FILE_SIGNATURES, getDocumentBlockStarts, OfficeParseError, readSheetRange }
export { DEFAULT_OFFICE_LIMITS, MAX_OFFICE_FILE_BYTES, OFFICE_SIZE_LIMITS } from './limits'
export type { OfficeLimits } from './limits'
export type { OfficeParseErrorCode } from './errors'
export type {
  DocBlock,
  FormatDetection,
  OfficeFormat,
  OfficeKind,
  OfficeMeta,
  OfficeWarning,
  OutlineEntry,
  ParsedDocument,
  ParsedOffice,
  ParsedWorkbook,
  SheetInfo,
  SheetReadOptions,
  SheetReadResult,
} from './model'

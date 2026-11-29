export type OfficeParseErrorCode =
  | 'invalid_args'
  | 'invalid_sheet'
  | 'invalid_range'
  | 'unsupported_format'
  | 'encrypted'
  | 'file_too_large'
  | 'invalid_file'
  | 'text_too_large'
  | 'zip_limit'
  | 'aborted'

export class OfficeParseError extends Error {
  readonly code: OfficeParseErrorCode
  readonly detail?: string

  constructor(code: OfficeParseErrorCode, message: string, detail?: string) {
    super(message)
    this.name = 'OfficeParseError'
    this.code = code
    this.detail = detail
  }
}

export function asOfficeParseError(error: unknown, stage: string): OfficeParseError {
  if (error instanceof OfficeParseError) return error
  const message = error instanceof Error ? error.message : String(error)
  return new OfficeParseError('invalid_file', `${stage}: ${message}`, message)
}

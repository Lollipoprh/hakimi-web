export type OfficeWriteErrorCode =
  | 'invalid_args'
  | 'unsupported_format'
  | 'too_large'
  | 'invalid_file'
  | 'zip_limit'
  | 'locked'
  | 'permission_denied'
  | 'changed_externally'

export class OfficeWriteError extends Error {
  readonly code: OfficeWriteErrorCode
  readonly detail?: string

  constructor(code: OfficeWriteErrorCode, message: string, detail?: string) {
    super(message)
    this.name = 'OfficeWriteError'
    this.code = code
    this.detail = detail
  }
}

export function asOfficeWriteError(error: unknown, stage: string): OfficeWriteError {
  if (error instanceof OfficeWriteError) return error
  const message = error instanceof Error ? error.message : String(error)
  return new OfficeWriteError('invalid_file', `${stage}: ${message}`, message)
}

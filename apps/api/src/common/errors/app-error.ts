import { type ApiErrorCode, httpStatusForErrorCode } from '@meowpay/shared'

/**
 * The only error type our own code throws on purpose.
 *
 * It carries a machine-readable `code`; the HTTP status is looked up from that
 * code, never passed in. One code, one status, in one table - so the same
 * failure can never come back as a 409 from one endpoint and a 400 from
 * another.
 */
export class AppError extends Error {
  readonly code: ApiErrorCode
  readonly status: number
  readonly details?: unknown

  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.status = httpStatusForErrorCode(code)
    this.details = details

    // Keep AppError itself out of the stack trace, so the top frame is the
    // line that actually refused the request.
    Error.captureStackTrace(this, AppError)
  }
}

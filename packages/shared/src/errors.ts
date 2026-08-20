/**
 * The error contract.
 *
 * Every failure the API can produce comes back in exactly one shape:
 *
 *     {
 *       "code": "INSUFFICIENT_FUNDS",
 *       "message": "Not enough treats.",
 *       "requestId": "req_8f3a2c1d4e5b6a70"
 *     }
 *
 * The three fields do three different jobs, and it matters that they stay
 * separate:
 *
 *   code       For programs. This NEVER changes once shipped. An app on
 *              someone's phone branches on it. Renaming it breaks that app.
 *   message    For humans. This is free to change, be translated, or be
 *              reworded. Nothing should ever branch on it.
 *   requestId  For support. The user reads it off the screen, quotes it, and
 *              we find every log line for that one request.
 *
 * The usual mistake is having only `message`, which forces clients to write
 * `if (error.message === 'Not enough treats')` - and then a wording change on
 * our side silently breaks their app.
 */

export const API_ERROR_CODES = {
  // --- the request itself was wrong -------------------------------------
  VALIDATION_FAILED: 400,
  INVALID_AMOUNT: 400,
  AMOUNT_TOO_LARGE: 400,
  NOTE_TOO_LONG: 400,
  IDEMPOTENCY_KEY_REQUIRED: 400,

  // --- who are you ------------------------------------------------------
  UNAUTHENTICATED: 401,

  // --- you may not do that ----------------------------------------------
  ACCOUNT_NOT_TRANSFERABLE: 403,

  // --- we could not find it ---------------------------------------------
  ACCOUNT_NOT_FOUND: 404,
  TRANSFER_NOT_FOUND: 404,
  ROUTE_NOT_FOUND: 404,

  // --- the request is fine, the current state is not --------------------
  INSUFFICIENT_FUNDS: 409,
  IDEMPOTENCY_KEY_CONFLICT: 409,
  TRANSFER_CONFLICT: 409,

  // --- we understood you, but it does not make sense --------------------
  SELF_TRANSFER_NOT_ALLOWED: 422,
  CURRENCY_MISMATCH: 422,

  // --- our fault --------------------------------------------------------
  INTERNAL_ERROR: 500,
  LOCK_TIMEOUT: 503,
} as const

export type ApiErrorCode = keyof typeof API_ERROR_CODES

export interface ApiErrorBody {
  code: ApiErrorCode
  message: string
  requestId: string
  /** Extra machine-readable context. Field-level problems, mostly. */
  details?: unknown
}

export function httpStatusForErrorCode(code: ApiErrorCode): number {
  return API_ERROR_CODES[code]
}

/**
 * Why INSUFFICIENT_FUNDS is 409 and not 400 or 500.
 *
 *   400 says "your request is malformed". It is not - it is a perfectly good
 *       request. Nothing about it needs fixing.
 *   500 says "we broke". We did not - we worked correctly and said no.
 *   409 says "this conflicts with the current state of the resource". That is
 *       exactly what happened, and it carries the right hint: the same request
 *       sent later, after money arrives, could succeed.
 *
 * Stripe uses 402 Payment Required for declines, which is also defensible.
 * We use 409 because nothing here is about payment method - it is about the
 * state of a balance at a moment in time.
 */

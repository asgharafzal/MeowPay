import type { ApiErrorCode } from '@meowpay/shared'

import { AppError } from './app-error'

/**
 * Turning a Postgres failure into an answer a client can act on.
 *
 * Postgres reports failures with five-character SQLSTATE codes. They are
 * stable across versions and far better to branch on than error text, which
 * changes with the server's language settings.
 *
 * The list below is short on purpose: these are the only ones our transfer
 * path can realistically produce.
 */
export const POSTGRES_ERROR_CODES = {
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  CHECK_VIOLATION: '23514',
  NOT_NULL_VIOLATION: '23502',
  /** Raised by our append-only triggers on ledger_entries. */
  RESTRICT_VIOLATION: '23001',
  SERIALIZATION_FAILURE: '40001',
  DEADLOCK_DETECTED: '40P01',
  /** Raised when SET LOCAL lock_timeout runs out waiting for a row lock. */
  LOCK_NOT_AVAILABLE: '55P03',
  /** Raised when statement_timeout cancels a query. */
  QUERY_CANCELED: '57014',
} as const

interface PostgresError {
  code: string
  constraint?: string
  detail?: string
  table?: string
}

export function isPostgresError(error: unknown): error is PostgresError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    // A SQLSTATE is exactly five characters: digits and capitals, e.g. 40P01.
    /^[0-9A-Z]{5}$/.test(error.code)
  )
}

/**
 * Map a Postgres failure to one of our error codes, or `null` if we have no
 * sensible answer - in which case the caller turns it into a 500.
 *
 * The important judgement call is here: a CHECK violation becomes a **500**,
 * not a 400.
 *
 * `ck_accounts_balance_not_negative` firing does not mean the client did
 * something wrong. It means our service let a transfer through that should
 * have been refused - the database caught a bug we did not. Telling the client
 * "bad request" would hide our own failure behind their name. So it is a 500,
 * it is logged at error level with the constraint name, and it should page
 * somebody.
 */
export function postgresErrorToAppError(error: unknown): AppError | null {
  if (!isPostgresError(error)) return null

  switch (error.code) {
    // Two transactions took row locks in a different order. Our transfer path
    // orders locks by id so this should be impossible there - but if it ever
    // happens, it is safe to retry, so say so with a retryable status.
    case POSTGRES_ERROR_CODES.DEADLOCK_DETECTED:
    case POSTGRES_ERROR_CODES.SERIALIZATION_FAILURE:
      return new AppError(
        'TRANSFER_CONFLICT',
        'Another transfer touched the same accounts at the same moment. Please try again.',
      )

    // Somebody held the row lock longer than we were willing to wait.
    // 503 rather than 500: nothing is broken, the system is just busy.
    case POSTGRES_ERROR_CODES.LOCK_NOT_AVAILABLE:
    case POSTGRES_ERROR_CODES.QUERY_CANCELED:
      return new AppError('LOCK_TIMEOUT', 'The system is busy. Please try again in a moment.')

    // Our own bug, caught by the database. Never blame the client for this.
    case POSTGRES_ERROR_CODES.CHECK_VIOLATION:
    case POSTGRES_ERROR_CODES.NOT_NULL_VIOLATION:
    case POSTGRES_ERROR_CODES.RESTRICT_VIOLATION:
    case POSTGRES_ERROR_CODES.FOREIGN_KEY_VIOLATION:
      return null

    default:
      return null
  }
}

/** Named for logs: `23514` on its own tells a reader nothing. */
export function describePostgresError(error: unknown): Record<string, string> | undefined {
  if (!isPostgresError(error)) return undefined

  const names = Object.entries(POSTGRES_ERROR_CODES).find(([, code]) => code === error.code)

  const described: Record<string, string> = { pgCode: error.code }
  if (names) described.pgCodeName = names[0]
  if (error.constraint) described.pgConstraint = error.constraint
  if (error.table) described.pgTable = error.table

  return described
}

export const POSTGRES_ERROR_CODE_VALUES: readonly string[] = Object.values(POSTGRES_ERROR_CODES)

/** Exported so tests can assert every code we claim to handle is handled. */
export function isRetryableConflict(error: unknown): boolean {
  return (
    isPostgresError(error) &&
    (error.code === POSTGRES_ERROR_CODES.DEADLOCK_DETECTED ||
      error.code === POSTGRES_ERROR_CODES.SERIALIZATION_FAILURE)
  )
}

export type { ApiErrorCode }

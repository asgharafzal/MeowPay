import { isRetryableConflict } from '../errors/postgres-error'

/**
 * Run a database transaction again if Postgres refused it for a reason that
 * retrying can fix.
 *
 * There are exactly two such reasons, and they are both safe to retry because
 * a refused transaction leaves **nothing** behind - it rolled back completely,
 * so a second attempt starts from a clean state and cannot double-spend.
 *
 *   40P01  deadlock detected      two transactions waited on each other
 *   40001  serialization failure  the database could not order them
 *
 * ## Why this should never fire on the transfer path
 *
 * Our transfer locks both accounts with `ORDER BY id FOR UPDATE`. Every
 * transaction therefore takes locks in the same global order, so a cycle -
 * A waits for B while B waits for A - cannot form. Deadlock there is not
 * unlikely; it is structurally impossible.
 *
 * ## So why keep it
 *
 * Because "impossible" holds only for the code paths that follow the rule.
 * A migration, an admin script, a future feature or a background job could
 * take locks in some other order and drag a perfectly correct transfer into a
 * cycle with it. When that happens, the transfer is the innocent party - and
 * losing an innocent transfer to somebody else's mistake is a worse outcome
 * than retrying it.
 *
 * It is a seatbelt, not a plan. The lock ordering is the plan.
 */
export async function retryOnLockConflict<T>(
  work: () => Promise<T>,
  options: { attempts?: number; onRetry?: (attempt: number, error: unknown) => void } = {},
): Promise<T> {
  const attempts = options.attempts ?? 3
  let lastError: unknown

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await work()
    } catch (error) {
      // Anything that is not a lock conflict is a real failure. Retrying it
      // would just do the same wrong thing again, more slowly.
      if (!isRetryableConflict(error)) throw error

      lastError = error
      options.onRetry?.(attempt, error)
    }
  }

  // Out of attempts. Let the exception filter turn this into a 409 that tells
  // the caller it is worth trying again - rather than a 500 that says we broke.
  throw lastError
}

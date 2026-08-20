/**
 * Makes TypeORM's `query()` results a consistent shape.
 *
 * TypeORM does not return RETURNING rows the same way for every statement:
 *
 *     INSERT ... RETURNING id   ->  [{ id: '...' }]
 *     UPDATE ... RETURNING n    ->  [[{ n: '6' }], 1]     <- rows are nested
 *     DELETE ... RETURNING n    ->  [[{ n: '6' }], 1]     <- and so are these
 *
 * That difference is quiet and expensive. Destructure an UPDATE result the way
 * you would an INSERT result and you get the inner array instead of a row, so
 * `row.balance_minor` is `undefined` - and `undefined` written to a money
 * column becomes NULL. We hit exactly that while writing the seed.
 *
 * These two helpers exist so no caller has to remember which is which.
 */

/** Pull the RETURNING rows out of any statement, in one shape. */
export function returnedRows<T>(result: unknown): T[] {
  if (
    Array.isArray(result) &&
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  ) {
    // UPDATE / DELETE: [rows, affectedCount]
    return result[0] as T[]
  }

  // INSERT / SELECT: already just rows.
  return (Array.isArray(result) ? result : []) as T[]
}

/**
 * Pull exactly one row, or fail loudly.
 *
 * Used for money writes, where "the update matched no rows" must never be
 * mistaken for "the update worked". Silence there is how a balance stays
 * unchanged while the ledger says it moved.
 */
export function exactlyOneRow<T>(result: unknown, context: string): T {
  const rows = returnedRows<T>(result)

  if (rows.length !== 1) {
    throw new Error(`${context}: expected exactly 1 row, got ${rows.length}.`)
  }

  return rows[0] as T
}

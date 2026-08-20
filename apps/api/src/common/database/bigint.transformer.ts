import type { ValueTransformer } from 'typeorm'

/**
 * Maps a Postgres `bigint` column to a plain JavaScript number, safely.
 *
 * Why this file exists
 * --------------------
 * The `pg` driver hands back `bigint` columns as **strings**, not numbers.
 * That is on purpose: a Postgres bigint can hold values far larger than a
 * JavaScript number can count without losing digits.
 *
 * If we ignore that, money silently breaks in the worst possible way:
 *
 *     balance + amount     ->  "50000" + 500  ->  "50000500"   (text join!)
 *     balance - amount     ->  "50000" - 500  ->  49500        (works)
 *
 * One of those is addition and the other is string concatenation, and nothing
 * warns you. So we convert here, once, in one place.
 *
 * The safety net
 * --------------
 * JavaScript can only count whole numbers exactly up to 9,007,199,254,740,991
 * (`Number.MAX_SAFE_INTEGER`). Above that it starts rounding:
 *
 *     9007199254740992 === 9007199254740993   ->  true
 *
 * Our amounts are nowhere near that - it is 90 trillion treats - but "nowhere
 * near" is not a guarantee. So we throw instead of rounding. A loud crash is a
 * bug report; a quiet rounding is a customer whose balance is wrong forever.
 */
export const bigintTransformer: ValueTransformer = {
  /** JavaScript -> database. */
  to(value: unknown): string | null {
    if (value === null || value === undefined) return null

    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
      throw new Error(
        `Refusing to write ${JSON.stringify(value)} to a money column. ` +
          `Money must be a whole number of minor units within the safe integer range.`,
      )
    }

    return String(value)
  },

  /** Database -> JavaScript. */
  from(value: unknown): number | null {
    if (value === null || value === undefined) return null

    const parsed = Number(value)

    if (!Number.isSafeInteger(parsed)) {
      throw new Error(
        `Money column returned ${JSON.stringify(value)}, which JavaScript cannot hold exactly. ` +
          `Serialise this value as a string instead of rounding it.`,
      )
    }

    return parsed
  },
}

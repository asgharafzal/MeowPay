/**
 * Money maths for MeowPay.
 *
 * One rule runs through this whole file: **money is a whole number of crumbs,
 * and a float never touches it.**
 *
 *     1 treat = 100 crumbs        (exactly like 1 rupee = 100 paisa)
 *     123.45 treats  ->  12345 crumbs
 *
 * Why not just store 123.45? Because a computer cannot write 0.1 in binary,
 * the same way you cannot write 1/3 in decimal. It stores something very close
 * and the error compounds:
 *
 *     0.1 + 0.2            ->  0.30000000000000004
 *     0.1 + 0.2 === 0.3    ->  false
 *
 * That is enough to refuse a cat who has exactly enough treats, and enough to
 * make a ledger that never quite adds up.
 *
 * The decimal point in this file is a *display* choice, like a date format. It
 * is put in when we print and taken out when we read. It is never stored.
 */

/** How many crumbs make one treat. */
export const CRUMBS_PER_TREAT = 100

/**
 * The most any single transfer may move: 1,000,000.00 treats.
 *
 * Not because the database cannot hold more, but because a number far outside
 * normal use is much more likely to be a bug or an attack than a real payment.
 * Real payment systems all have a per-transaction cap for this reason.
 */
export const MAX_TRANSFER_CRUMBS = 100_000_000

/** Longest note a sender may attach. Matches the database CHECK exactly. */
export const MAX_NOTE_LENGTH = 140

/**
 * Is this a value we are willing to treat as money?
 *
 * Whole, and inside the range JavaScript counts exactly. Above
 * Number.MAX_SAFE_INTEGER, JavaScript starts rounding quietly:
 *
 *     9007199254740992 === 9007199254740993   ->  true
 */
export function isCrumbAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

function assertCrumbAmount(value: number, what: string): void {
  if (!isCrumbAmount(value)) {
    throw new TypeError(
      `${what} must be a whole number of crumbs within the safe integer range, got ${String(value)}.`,
    )
  }
}

/**
 * Crumbs -> a plain decimal string, with no thousands separators.
 *
 *     12345  ->  "123.45"
 *       1    ->  "0.01"
 *   -85000   ->  "-850.00"
 *
 * This is the form `parseTreats` reads back, so the two round-trip.
 */
export function formatTreatsRaw(crumbs: number): string {
  assertCrumbAmount(crumbs, 'crumbs')

  const sign = crumbs < 0 ? '-' : ''
  const absolute = Math.abs(crumbs)

  // Integer division and remainder. No division that produces a fraction, so
  // no float ever appears.
  const whole = Math.floor(absolute / CRUMBS_PER_TREAT)
  const fraction = absolute % CRUMBS_PER_TREAT

  return `${sign}${whole}.${String(fraction).padStart(2, '0')}`
}

/**
 * Crumbs -> what a human reads on screen, with thousands separators.
 *
 *     1234567  ->  "12,345.67"
 *
 * Display only. Never feed this back into `parseTreats` - use
 * `formatTreatsRaw` for that.
 */
export function formatTreats(crumbs: number): string {
  const raw = formatTreatsRaw(crumbs)
  const dot = raw.indexOf('.')
  const whole = raw.slice(0, dot)
  const fraction = raw.slice(dot)

  // Put a comma before every group of three digits, counting from the right,
  // without touching a leading minus sign.
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + fraction
}

export type ParseTreatsFailure = 'EMPTY' | 'NOT_A_NUMBER' | 'TOO_MANY_DECIMAL_PLACES' | 'TOO_LARGE'

export type ParseTreatsResult =
  { ok: true; crumbs: number } | { ok: false; reason: ParseTreatsFailure }

/** Digits, then optionally a dot and one or two more digits. Nothing else. */
const TREAT_AMOUNT = /^(\d+)(?:\.(\d{1,2}))?$/

/**
 * What a human typed -> crumbs.
 *
 *     "12"      ->  1200
 *     "12.3"    ->  1230
 *     "12.34"   ->  1234
 *     "0.01"    ->     1
 *
 * Note what this does NOT do: it never calls `parseFloat`, and it never does
 * `Number("12.34") * 100`. That second one looks harmless. It is not.
 *
 * Of the 100,000 amounts from 0.01 to 1000.00, **9,175 of them** come out
 * wrong that way. Roughly one in eleven:
 *
 *     Number("0.07") * 100   ->  7.000000000000001
 *     Number("0.29") * 100   ->  28.999999999999996
 *     Number("0.55") * 100   ->  55.00000000000001
 *
 * `Math.round` would paper over those, but rounding is a decision, and every
 * decision is a place to be wrong. Compare `(1.005).toFixed(2)`, which gives
 * "1.00" rather than "1.01" for the same underlying reason.
 *
 * So instead we split the string on the dot and do whole-number arithmetic on
 * the two halves. The value never passes through a float at all, so there is
 * nothing to round and nothing to get wrong.
 *
 * No minus sign is accepted. A send box must not be able to express a negative
 * amount, because "send -500" is a way to pull money OUT of someone else.
 */
export function parseTreats(input: string): ParseTreatsResult {
  const trimmed = input.trim()

  if (trimmed === '') {
    return { ok: false, reason: 'EMPTY' }
  }

  // Told apart from a general format error so the UI can say something useful:
  // "treats only go to 2 decimal places" beats "that is not a number".
  if (/^\d+\.\d{3,}$/.test(trimmed)) {
    return { ok: false, reason: 'TOO_MANY_DECIMAL_PLACES' }
  }

  const match = TREAT_AMOUNT.exec(trimmed)

  if (!match) {
    return { ok: false, reason: 'NOT_A_NUMBER' }
  }

  const wholeText = match[1] ?? '0'
  const fractionText = (match[2] ?? '').padEnd(2, '0')

  // Guard before converting: a 25-digit string becomes a float in Number()
  // and loses its last digits before we ever get to check it.
  if (wholeText.length > 15) {
    return { ok: false, reason: 'TOO_LARGE' }
  }

  const crumbs = Number(wholeText) * CRUMBS_PER_TREAT + Number(fractionText)

  if (!Number.isSafeInteger(crumbs)) {
    return { ok: false, reason: 'TOO_LARGE' }
  }

  return { ok: true, crumbs }
}

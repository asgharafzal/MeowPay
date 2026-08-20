import { isCrumbAmount, MAX_NOTE_LENGTH, MAX_TRANSFER_CRUMBS } from '@meowpay/shared'

import type { AccountKind } from '../accounts/account.entity'

/**
 * Every rule about whether a transfer is allowed, as pure functions.
 *
 * Pure means: no database, no HTTP, no clock, no randomness. The same input
 * always gives the same answer. That matters for three reasons.
 *
 *   1. These rules are the part that must never be wrong, and pure functions
 *      are the only part you can test exhaustively in milliseconds.
 *   2. The service in phase 6 becomes small and boring: lock the rows, ask
 *      this function, write the result. Locking and money rules stop being
 *      tangled together.
 *   3. When the interviewer asks "what happens if the amount is zero", the
 *      answer is a test name, not a guess.
 *
 * Nothing here throws for an expected outcome. "You do not have enough treats"
 * is a normal answer to a normal question, not an exception. Exceptions are
 * for things we did not plan for.
 */

/** What the service reads from a locked account row and passes in here. */
export interface AccountSnapshot {
  id: string
  catId: string
  currency: string
  kind: AccountKind
  balanceMinor: number
}

export interface TransferAttempt {
  source: AccountSnapshot
  destination: AccountSnapshot
  amountMinor: number
  currency: string
  note: string | null
}

export const TRANSFER_REFUSAL_CODES = [
  'INVALID_AMOUNT',
  'AMOUNT_TOO_LARGE',
  'SELF_TRANSFER_NOT_ALLOWED',
  'ACCOUNT_NOT_TRANSFERABLE',
  'CURRENCY_MISMATCH',
  'NOTE_TOO_LONG',
  'INSUFFICIENT_FUNDS',
] as const

export type TransferRefusalCode = (typeof TRANSFER_REFUSAL_CODES)[number]

export interface TransferRefusal {
  code: TransferRefusalCode
  message: string
}

export type TransferDecision =
  | {
      allowed: true
      /** What the source balance becomes. The service writes exactly this. */
      sourceBalanceAfter: number
      /** What the destination balance becomes. */
      destinationBalanceAfter: number
    }
  | { allowed: false; refusal: TransferRefusal }

function refuse(code: TransferRefusalCode, message: string): TransferDecision {
  return { allowed: false, refusal: { code, message } }
}

/**
 * Decide whether this transfer may happen, and work out the two new balances.
 *
 * The order of the checks is on purpose, cheapest and most certain first:
 *
 *   1. Is the amount even a number we can work with?  - no accounts needed
 *   2. Is it within the per-transfer cap?
 *   3. Are the two accounts different?                - a fact about the request
 *   4. Are both accounts ones a customer may use?
 *   5. Do the currencies line up?                     - facts about the accounts
 *   6. Is the note short enough?
 *   7. Is there enough money?                         - LAST, on purpose
 *
 * Balance goes last because it is the only check whose answer changes from one
 * second to the next. Everything above it is either right or wrong forever, so
 * a client that gets one of those errors knows retrying will not help. Getting
 * INSUFFICIENT_FUNDS means "not right now" - a different kind of answer, and
 * the one worth putting last so it is never masked by a fixable mistake.
 */
export function decideTransfer(attempt: TransferAttempt): TransferDecision {
  const { source, destination, amountMinor, currency, note } = attempt

  // 1. The amount must be whole crumbs, and more than nothing.
  //
  // `isCrumbAmount` also rejects NaN, Infinity and 12.5 - all of which would
  // otherwise reach the arithmetic below and produce a nonsense balance.
  if (!isCrumbAmount(amountMinor) || amountMinor <= 0) {
    return refuse('INVALID_AMOUNT', 'Amount must be a whole number of crumbs greater than zero.')
  }

  // 2. A cap, so a stray extra zero is caught here rather than in support.
  if (amountMinor > MAX_TRANSFER_CRUMBS) {
    return refuse('AMOUNT_TOO_LARGE', 'That is more than a single transfer may move.')
  }

  // 3. Sending to yourself.
  //
  // Not just pointless: the service locks both account rows, and the same row
  // twice would mean two ledger entries on one account for one transfer.
  if (source.id === destination.id) {
    return refuse('SELF_TRANSFER_NOT_ALLOWED', 'A cat cannot send treats to itself.')
  }

  // 4. The treasury is not a wallet a customer may touch.
  //
  // It is the account that issues treats, and it is allowed to go negative.
  // Letting a customer send to or from it would let anyone create treats.
  if (source.kind !== 'CUSTOMER' || destination.kind !== 'CUSTOMER') {
    return refuse('ACCOUNT_NOT_TRANSFERABLE', 'That account cannot send or receive treats.')
  }

  // 5. No accidental currency conversion. Two accounts holding different
  //    currencies are not comparable, and 500 of one is not 500 of the other.
  if (source.currency !== destination.currency || source.currency !== currency) {
    return refuse('CURRENCY_MISMATCH', 'Both accounts must hold the same currency.')
  }

  // 6. Matches the database CHECK, so this is refused with a clear message
  //    rather than a constraint error at write time.
  if (note !== null && note.length > MAX_NOTE_LENGTH) {
    return refuse('NOTE_TOO_LONG', `A note may be at most ${MAX_NOTE_LENGTH} characters.`)
  }

  // 7. Enough money. Read from a LOCKED row, or this check is worthless -
  //    see the comment below.
  if (source.balanceMinor < amountMinor) {
    return refuse('INSUFFICIENT_FUNDS', 'Not enough treats.')
  }

  return {
    allowed: true,
    sourceBalanceAfter: source.balanceMinor - amountMinor,
    destinationBalanceAfter: destination.balanceMinor + amountMinor,
  }
}

/**
 * A note on what this function CANNOT do.
 *
 * It cannot stop two transfers racing each other. Given the same snapshot it
 * will happily say yes twice, because that is the honest answer to the
 * question it was asked: "given this balance, is this allowed?"
 *
 * Stopping the race is the caller's job, and it is done by reading the balance
 * inside a transaction that holds a row lock:
 *
 *     SELECT ... WHERE id IN ($1, $2) ORDER BY id FOR UPDATE
 *
 * Keeping the two apart is the point. The rules are pure and exhaustively
 * tested. The locking is one line of SQL in one place. Tangled together they
 * would be neither.
 */

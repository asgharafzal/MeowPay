/**
 * What the API sends back.
 *
 * These live in the shared package so the web app is typed against the same
 * definitions the API implements. If a field is renamed here, the browser code
 * stops compiling - which is the moment you want to find out, not at runtime
 * in front of a customer.
 *
 * Two rules the shapes follow:
 *
 *   1. **Money is always a whole number of crumbs**, in a field ending in
 *      `Minor`. Never a decimal, never a pre-formatted string. Formatting is a
 *      presentation choice - the web app calls `formatTreats()` from this same
 *      package, so there is one implementation and it cannot drift.
 *
 *   2. **Times are ISO 8601 strings in UTC.** A JSON number would be ambiguous
 *      between seconds and milliseconds, and a local time would be wrong for
 *      everyone but the server.
 */

/** A cat, as everyone else sees them. Never includes anything private. */
export interface CatSummary {
  id: string
  handle: string
  displayName: string
}

export interface CatListResponse {
  cats: CatSummary[]
}

export interface AccountResponse {
  id: string
  currency: string
  /** Crumbs. 1 treat = 100 crumbs. */
  balanceMinor: number
  cat: CatSummary
  updatedAt: string
}

export type LedgerDirection = 'DEBIT' | 'CREDIT'

/**
 * One line in a cat's history.
 *
 * This comes from `ledger_entries`, not from `transfers`, and that is the
 * point. The ledger already holds exactly one row per account per movement, so
 * "what happened to my wallet" is a single indexed read - no unions, no
 * "where I am the sender OR the receiver".
 */
export interface TransactionResponse {
  id: string
  transferId: string
  direction: LedgerDirection
  amountMinor: number
  /** This account's balance immediately after this entry. */
  balanceAfterMinor: number
  currency: string
  note: string | null
  /** The cat on the other side of this movement. */
  counterparty: CatSummary
  createdAt: string
}

export interface TransactionListResponse {
  transactions: TransactionResponse[]
  /** Pass back as `?cursor=` for the next page. `null` means you reached the end. */
  nextCursor: string | null
}

export type TransferStatus = 'COMPLETED' | 'FAILED'

/** One side of a transfer, as shown on a receipt. */
export interface TransferLeg {
  id: string
  accountId: string
  direction: LedgerDirection
  amountMinor: number
  balanceAfterMinor: number
}

export interface TransferResponse {
  id: string
  status: TransferStatus
  amountMinor: number
  currency: string
  note: string | null
  failureCode: string | null
  from: CatSummary
  to: CatSummary
  /**
   * Both sides of the double entry: exactly one DEBIT and one CREDIT for a
   * COMPLETED transfer, and none at all for a FAILED one - the money never
   * moved, so there is nothing to record about it.
   */
  legs: TransferLeg[]
  createdAt: string
}

/** Page size for history. */
export const DEFAULT_PAGE_SIZE = 20
export const MAX_PAGE_SIZE = 100

import { Injectable } from '@nestjs/common'
import type {
  LedgerDirection,
  TransactionListResponse,
  TransactionResponse,
  TransferLeg,
  TransferResponse,
  TransferStatus,
} from '@meowpay/shared'
import { InjectDataSource } from '@nestjs/typeorm'
import { DataSource } from 'typeorm'

import { crumbsFromDatabase } from '../common/database/bigint.transformer'
import { returnedRows } from '../common/database/query-result'
import { AppError } from '../common/errors/app-error'

interface TransactionRow {
  id: string
  transfer_id: string
  direction: LedgerDirection
  amount_minor: string
  balance_after: string
  currency: string
  note: string | null
  created_at: Date
  counterparty_id: string
  counterparty_handle: string
  counterparty_name: string
}

interface TransferRow {
  id: string
  status: TransferStatus
  amount_minor: string
  currency: string
  note: string | null
  failure_code: string | null
  created_at: Date
  source_cat_id: string
  source_handle: string
  source_name: string
  destination_cat_id: string
  destination_handle: string
  destination_name: string
}

interface LegRow {
  id: string
  account_id: string
  direction: LedgerDirection
  amount_minor: string
  balance_after: string
}

@Injectable()
export class TransfersReadService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * A cat's history, newest first.
   *
   * ## Why this reads from `ledger_entries` and not from `transfers`
   *
   * The obvious query is over `transfers`:
   *
   *     WHERE source_account_id = $1 OR destination_account_id = $1
   *
   * An OR across two columns cannot use one index well, so Postgres either
   * scans the table or stitches two index scans together and sorts the result.
   * Then the application has to work out, per row, whether this cat was the
   * sender or the receiver, and flip the sign accordingly.
   *
   * The ledger already answers that. It holds exactly one row per account per
   * movement, with the direction and the balance stamped on it. So the query
   * is a single equality on `account_id`, ordered by `id`, which is precisely
   * `ix_ledger_entries_account_id_desc`. No OR, no sort, no sign flipping.
   *
   * This is double-entry paying for itself somewhere other than correctness.
   *
   * ## Why the cursor is an id and not an offset
   *
   * `OFFSET 10000` makes Postgres walk and discard ten thousand rows before
   * returning anything, so page 500 costs five hundred times page 1.
   *
   * Worse, offsets are wrong under writes. Between loading page 1 and page 2,
   * a new transfer arrives and shifts everything down one - so row 20 appears
   * on both pages, and eventually a row is skipped entirely. On a bank
   * statement that is not a cosmetic bug.
   *
   * A cursor says "carry on from this exact row". New rows arriving above it
   * change nothing. It is one index seek regardless of depth, and it stays
   * correct while people are spending money.
   *
   * This works because UUID v7 climbs with time: `id < cursor` means "older
   * than", which with a random v4 id would be meaningless.
   */
  async listTransactions(
    accountId: string,
    limit: number,
    cursor: string | null,
  ): Promise<TransactionListResponse> {
    // Ask for one more row than we will return. If it comes back, there is
    // another page - which beats a second COUNT(*) query over the whole table
    // just to answer "is there more?".
    const rows = returnedRows<TransactionRow>(
      await this.dataSource.query(
        `SELECT l.id,
                l.transfer_id,
                l.direction,
                l.amount_minor,
                l.balance_after,
                l.created_at,
                t.currency,
                t.note,
                other_cat.id           AS counterparty_id,
                other_cat.handle       AS counterparty_handle,
                other_cat.display_name AS counterparty_name
         FROM ledger_entries l
         JOIN transfers t ON t.id = l.transfer_id
         -- The other side of this movement: if we were debited, the money went
         -- to the destination; if we were credited, it came from the source.
         JOIN accounts other_account
           ON other_account.id = CASE
                WHEN l.direction = 'DEBIT' THEN t.destination_account_id
                ELSE t.source_account_id
              END
         JOIN cats other_cat ON other_cat.id = other_account.cat_id
         WHERE l.account_id = $1
           AND ($2::uuid IS NULL OR l.id < $2::uuid)
         ORDER BY l.id DESC
         LIMIT $3`,
        [accountId, cursor, limit + 1],
      ),
    )

    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows

    return {
      transactions: page.map(toTransaction),
      // The cursor is the last id on this page, so the next call asks for
      // everything older than it.
      nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
    }
  }

  /**
   * One transfer, with both sides of its double entry.
   *
   * `requestingCatId` is not optional. A transfer belongs to exactly two cats,
   * and nobody else may read it.
   */
  async getTransfer(transferId: string, requestingCatId: string): Promise<TransferResponse> {
    const rows = returnedRows<TransferRow>(
      await this.dataSource.query(
        `SELECT t.id,
                t.status,
                t.amount_minor,
                t.currency,
                t.note,
                t.failure_code,
                t.created_at,
                source_cat.id           AS source_cat_id,
                source_cat.handle       AS source_handle,
                source_cat.display_name AS source_name,
                dest_cat.id             AS destination_cat_id,
                dest_cat.handle         AS destination_handle,
                dest_cat.display_name   AS destination_name
         FROM transfers t
         JOIN accounts source_account ON source_account.id = t.source_account_id
         JOIN cats source_cat         ON source_cat.id = source_account.cat_id
         JOIN accounts dest_account   ON dest_account.id = t.destination_account_id
         JOIN cats dest_cat           ON dest_cat.id = dest_account.cat_id
         WHERE t.id = $1
           -- Only the two cats involved may read it.
           AND (source_account.cat_id = $2 OR dest_account.cat_id = $2)`,
        [transferId, requestingCatId],
      ),
    )

    const transfer = rows[0]

    if (!transfer) {
      // Deliberately the same answer for "no such transfer" and "not yours".
      //
      // A 403 would confirm the transfer exists, which is exactly what an
      // outsider guessing ids wants to learn. It also leaks that two specific
      // cats did business, which is itself private.
      //
      // The check is in the WHERE clause rather than in an `if` afterwards, so
      // there is no version of this code that reads the row first and forgets
      // to check second.
      throw new AppError('TRANSFER_NOT_FOUND', 'No such transfer.')
    }

    const legs = returnedRows<LegRow>(
      await this.dataSource.query(
        `SELECT id, account_id, direction, amount_minor, balance_after
         FROM ledger_entries
         WHERE transfer_id = $1
         -- DEBIT before CREDIT: money leaves, then it arrives. That is the
         -- order a person reads a receipt in.
         ORDER BY direction DESC`,
        [transferId],
      ),
    )

    return {
      id: transfer.id,
      status: transfer.status,
      amountMinor: crumbsFromDatabase(transfer.amount_minor),
      currency: transfer.currency,
      note: transfer.note,
      failureCode: transfer.failure_code,
      from: {
        id: transfer.source_cat_id,
        handle: transfer.source_handle,
        displayName: transfer.source_name,
      },
      to: {
        id: transfer.destination_cat_id,
        handle: transfer.destination_handle,
        displayName: transfer.destination_name,
      },
      legs: legs.map(toLeg),
      createdAt: transfer.created_at.toISOString(),
    }
  }
}

function toTransaction(row: TransactionRow): TransactionResponse {
  return {
    id: row.id,
    transferId: row.transfer_id,
    direction: row.direction,
    amountMinor: crumbsFromDatabase(row.amount_minor),
    balanceAfterMinor: crumbsFromDatabase(row.balance_after),
    currency: row.currency,
    note: row.note,
    counterparty: {
      id: row.counterparty_id,
      handle: row.counterparty_handle,
      displayName: row.counterparty_name,
    },
    createdAt: row.created_at.toISOString(),
  }
}

function toLeg(row: LegRow): TransferLeg {
  return {
    id: row.id,
    accountId: row.account_id,
    direction: row.direction,
    amountMinor: crumbsFromDatabase(row.amount_minor),
    balanceAfterMinor: crumbsFromDatabase(row.balance_after),
  }
}

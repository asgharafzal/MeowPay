import { Injectable } from '@nestjs/common'
import type { ApiErrorCode, TransferResponse } from '@meowpay/shared'
import { InjectDataSource } from '@nestjs/typeorm'
import { PinoLogger } from 'nestjs-pino'
import type { EntityManager } from 'typeorm'
import { DataSource } from 'typeorm'

import { TREAT } from '../accounts/accounts.service'
import { crumbsFromDatabase } from '../common/database/bigint.transformer'
import { exactlyOneRow, returnedRows } from '../common/database/query-result'
import { retryOnLockConflict } from '../common/database/retry'
import { AppError } from '../common/errors/app-error'
import {
  IdempotencyService,
  isDuplicateKeyError,
  type StoredResponse,
} from '../idempotency/idempotency.service'
import { type AccountSnapshot, decideTransfer, type TransferRefusalCode } from './transfer-rules'

/** Who is retrying what. Every POST /v1/transfers carries one. */
export interface IdempotencyContext {
  catId: string
  key: string
  requestHash: string
}

export interface TransferOutcome {
  status: number
  body: TransferResponse
  /** True when this answer came from the key table rather than from work. */
  replayed: boolean
}

/**
 * A refusal that happened AFTER both accounts were found and locked.
 *
 * It carries the account ids because the refusal still has to be written down,
 * in its own transaction, once the money transaction has rolled back. Without
 * these we would know a transfer failed but not between whom.
 */
class TransferRefusedError extends Error {
  constructor(
    readonly code: TransferRefusalCode,
    message: string,
    readonly sourceAccountId: string,
    readonly destinationAccountId: string,
  ) {
    super(message)
    this.name = 'TransferRefusedError'
  }

  toAppError(): AppError {
    return new AppError(this.code, this.message)
  }
}

export interface TransferCommand {
  senderCatId: string
  /** Who to pay, by public handle - e.g. `@mittens`. */
  toHandle: string
  amountMinor: number
  currency: string
  note: string | null
}

/** One locked account row, plus who owns it. */
interface LockedAccountRow {
  id: string
  cat_id: string
  currency: string
  kind: 'CUSTOMER' | 'ISSUER'
  balance_minor: string
  handle: string
  display_name: string
}

/**
 * How long we are willing to wait for another transaction to release a row.
 *
 * Without this, a transfer blocked behind a stuck transaction waits forever,
 * holding a web worker and a database connection the whole time. A handful of
 * those and the whole service stops answering - one slow transaction becomes
 * an outage. Three seconds is far longer than a healthy transfer needs and far
 * shorter than a customer will wait.
 */
const LOCK_TIMEOUT = '3s'

@Injectable()
export class TransferExecutionService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly idempotency: IdempotencyService,
    private readonly logger: PinoLogger,
  ) {}

  /**
   * Move treats from one cat to another.
   *
   * Everything below happens inside ONE database transaction. Either all of it
   * lands or none of it does - there is no state of the world where money left
   * one wallet and never arrived in the other.
   *
   *     BEGIN
   *       SET LOCAL lock_timeout = '3s'
   *       (1) lock both accounts, in id order
   *       (2) work out which is which
   *       (3) ask the rules
   *       (4) write the transfer row
   *       (5) move both balances
   *       (6) write the two ledger entries
   *     COMMIT   <- we answer the caller only after this returns
   */
  async execute(
    command: TransferCommand,
    idempotency: IdempotencyContext,
  ): Promise<TransferOutcome> {
    const startedAt = process.hrtime.bigint()

    try {
      const outcome = await retryOnLockConflict(
        () =>
          this.dataSource.transaction('READ COMMITTED', (manager) =>
            this.attempt(manager, command, idempotency),
          ),
        {
          onRetry: (attempt) => {
            this.logger.warn(
              { attempt, toHandle: command.toHandle },
              'retrying after lock conflict',
            )
          },
        },
      )

      this.logger.info(
        {
          transferId: outcome.body.id,
          amountMinor: outcome.body.amountMinor,
          currency: outcome.body.currency,
          fromHandle: outcome.body.from.handle,
          toHandle: outcome.body.to.handle,
          idempotencyKey: idempotency.key,
          replayed: outcome.replayed,
          durationMs: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
        },
        outcome.replayed ? 'transfer replayed from idempotency key' : 'transfer completed',
      )

      return outcome
    } catch (error) {
      // Two requests carrying the same key arrived close enough together that
      // both got past the "have I seen this?" check. Only one could insert the
      // key row; this is the other one. Its work has rolled back, and the
      // winner's answer is now committed - so read it and return that.
      if (isDuplicateKeyError(error)) {
        this.logger.warn({ idempotencyKey: idempotency.key }, 'lost an idempotency key race')
        return this.replayAfterLosingRace(idempotency)
      }

      // A refusal. The money transaction is gone, so the refusal is written
      // down separately - see recordRefusal.
      if (error instanceof TransferRefusedError) {
        await this.recordRefusal(error, command, idempotency)
        throw error.toAppError()
      }

      throw error
    }
  }

  /**
   * One attempt, inside one transaction.
   *
   * The key is checked FIRST, before any money moves. Relying only on the
   * unique constraint at the end would be wrong: a retry that arrives after
   * the sender has spent the rest of their balance would fail with
   * INSUFFICIENT_FUNDS on the way to that constraint, and the caller would get
   * a refusal for a transfer that had already succeeded.
   */
  private async attempt(
    manager: EntityManager,
    command: TransferCommand,
    idempotency: IdempotencyContext,
  ): Promise<TransferOutcome> {
    const seenBefore = await this.idempotency.find(manager, idempotency.catId, idempotency.key)

    if (seenBefore) {
      // Same key, different request.
      //
      // This is a client bug, and both possible answers are worse than
      // refusing. Returning the first transfer's receipt tells them a payment
      // succeeded that never happened. Doing the new transfer defeats the
      // whole point of the key. So: say no, loudly, and let them fix it.
      if (seenBefore.requestHash !== idempotency.requestHash) {
        throw new AppError(
          'IDEMPOTENCY_KEY_CONFLICT',
          'That Idempotency-Key was already used for a different request. ' +
            'Use a new key for a new payment.',
        )
      }

      return replayStored(seenBefore)
    }

    const response = await this.executeInTransaction(manager, command)

    // Saved inside the SAME transaction that moved the money. If the commit
    // fails, the key is not saved either - so a retry does real work rather
    // than replaying an answer to something that never happened.
    await this.idempotency.save(manager, {
      catId: idempotency.catId,
      key: idempotency.key,
      requestHash: idempotency.requestHash,
      transferId: response.id,
      status: 201,
      body: response as unknown as Record<string, unknown>,
    })

    return { status: 201, body: response, replayed: false }
  }

  /** Read the winner's stored answer, in a fresh transaction. */
  private async replayAfterLosingRace(idempotency: IdempotencyContext): Promise<TransferOutcome> {
    const stored = await this.dataSource.transaction((manager) =>
      this.idempotency.find(manager, idempotency.catId, idempotency.key),
    )

    if (!stored) {
      // Only reachable if the winning row vanished between the constraint
      // firing and this read, which nothing in the system does.
      throw new AppError('TRANSFER_CONFLICT', 'That request is still being processed. Try again.')
    }

    return replayStored(stored)
  }

  /**
   * Write down a refusal, in its own transaction.
   *
   * This is the part most implementations skip, and it is why the key table
   * exists separately from `transfers` in the first place.
   *
   * When a transfer is refused, the whole transaction rolls back - including
   * anything we tried to record about the refusal. So the record has to be
   * written afterwards, in a second transaction. It stores two things:
   *
   *   - a FAILED transfer row, so the sender can see the attempt in their
   *     history rather than wondering whether it silently went through
   *   - the idempotency key with the refusal as its answer, so a retry with
   *     the same key gets the same refusal instead of quietly succeeding on a
   *     later attempt when money has arrived
   *
   * That second point is the important one. "Same key, same answer" has to
   * hold for no as well as for yes.
   *
   * If writing the record itself fails, we swallow it and log. The caller is
   * already being told no; turning a correct refusal into a 500 because our
   * bookkeeping hiccuped would be a worse answer.
   */
  private async recordRefusal(
    refusal: TransferRefusedError,
    command: TransferCommand,
    idempotency: IdempotencyContext,
  ): Promise<void> {
    try {
      await this.dataSource.transaction('READ COMMITTED', async (manager) => {
        const failed = exactlyOneRow<{ id: string }>(
          await manager.query(
            `INSERT INTO transfers
               (source_account_id, destination_account_id, amount_minor, currency,
                status, failure_code, note)
             VALUES ($1, $2, $3, $4, 'FAILED', $5, $6)
             RETURNING id`,
            [
              refusal.sourceAccountId,
              refusal.destinationAccountId,
              command.amountMinor,
              command.currency,
              refusal.code,
              command.note,
            ],
          ),
          'record failed transfer',
        )

        await this.idempotency.save(manager, {
          catId: idempotency.catId,
          key: idempotency.key,
          requestHash: idempotency.requestHash,
          transferId: failed.id,
          status: new AppError(refusal.code, refusal.message).status,
          // No requestId here on purpose. It is added when the answer is
          // rendered, so every response carries the id of the request that
          // received it - which is the one support will look for.
          body: { code: refusal.code, message: refusal.message },
        })
      })
    } catch (error) {
      if (isDuplicateKeyError(error)) return

      this.logger.error(
        { err: error, idempotencyKey: idempotency.key, refusalCode: refusal.code },
        'could not record a refused transfer',
      )
    }
  }

  private async executeInTransaction(
    manager: EntityManager,
    command: TransferCommand,
  ): Promise<TransferResponse> {
    // SET LOCAL, not SET: it applies to this transaction only and is undone on
    // commit or rollback. A plain SET would leak the setting onto whatever
    // request picks up this pooled connection next.
    await manager.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`)

    const { source, destination, sourceRow, destinationRow } = await this.lockBothAccounts(
      manager,
      command,
    )

    // ---------------------------------------------------------------------
    // The decision. Pure, exhaustively tested in phase 3, and reading from
    // balances that are now held under a row lock - which is the only thing
    // that makes the answer trustworthy.
    // ---------------------------------------------------------------------
    const decision = decideTransfer({
      source,
      destination,
      amountMinor: command.amountMinor,
      currency: command.currency,
      note: command.note,
    })

    if (!decision.allowed) {
      // Thrown as a TransferRefusedError, not an AppError, so the caller knows
      // it happened after both accounts were locked - and therefore that it
      // can be written down as a FAILED transfer between two known accounts.
      throw new TransferRefusedError(
        decision.refusal.code,
        decision.refusal.message,
        source.id,
        destination.id,
      )
    }

    // ---------------------------------------------------------------------
    // The instruction.
    // ---------------------------------------------------------------------
    const transferRow = exactlyOneRow<{ id: string; created_at: Date }>(
      await manager.query(
        `INSERT INTO transfers
           (source_account_id, destination_account_id, amount_minor, currency, status, note)
         VALUES ($1, $2, $3, $4, 'COMPLETED', $5)
         RETURNING id, created_at`,
        [source.id, destination.id, command.amountMinor, command.currency, command.note],
      ),
      'create transfer',
    )

    // ---------------------------------------------------------------------
    // The money.
    //
    // Written as `balance_minor - $1` rather than as the number the rules
    // worked out, so the arithmetic happens where the lock is held. Then we
    // check the result against what the rules predicted.
    // ---------------------------------------------------------------------
    const sourceAfter = crumbsFromDatabase(
      exactlyOneRow<{ balance_minor: string }>(
        await manager.query(
          `UPDATE accounts SET balance_minor = balance_minor - $1
           WHERE id = $2 RETURNING balance_minor`,
          [command.amountMinor, source.id],
        ),
        'debit source',
      ).balance_minor,
    )

    const destinationAfter = crumbsFromDatabase(
      exactlyOneRow<{ balance_minor: string }>(
        await manager.query(
          `UPDATE accounts SET balance_minor = balance_minor + $1
           WHERE id = $2 RETURNING balance_minor`,
          [command.amountMinor, destination.id],
        ),
        'credit destination',
      ).balance_minor,
    )

    // A rule that must always be true, checked rather than assumed.
    //
    // The rules read the balance under a lock and predicted the result. If the
    // database disagrees, the lock did not hold - and everything downstream,
    // including `balance_after` on the ledger, is now a lie. Better to roll the
    // whole thing back loudly than to write a ledger nobody can trust.
    if (
      sourceAfter !== decision.sourceBalanceAfter ||
      destinationAfter !== decision.destinationBalanceAfter
    ) {
      throw new Error(
        `Balance moved unexpectedly during a locked transfer. ` +
          `Expected ${decision.sourceBalanceAfter}/${decision.destinationBalanceAfter}, ` +
          `got ${sourceAfter}/${destinationAfter}.`,
      )
    }

    // ---------------------------------------------------------------------
    // The book.
    //
    // Both entries in ONE statement. Not for speed - the transaction already
    // makes them atomic - but because there is then no version of this code
    // with a line between the debit and the credit where something could be
    // inserted, thrown, or returned early.
    //
    // `uq_ledger_one_entry_per_direction` means the database refuses a second
    // DEBIT for this transfer even if we asked for one.
    // ---------------------------------------------------------------------
    const entries = returnedRows<{ id: string; direction: 'DEBIT' | 'CREDIT' }>(
      await manager.query(
        `INSERT INTO ledger_entries
           (transfer_id, account_id, direction, amount_minor, balance_after)
         VALUES ($1, $2, 'DEBIT',  $3, $4),
                ($1, $5, 'CREDIT', $3, $6)
         RETURNING id, direction`,
        [
          transferRow.id,
          source.id,
          command.amountMinor,
          sourceAfter,
          destination.id,
          destinationAfter,
        ],
      ),
    )

    const debitId = entries.find((entry) => entry.direction === 'DEBIT')?.id
    const creditId = entries.find((entry) => entry.direction === 'CREDIT')?.id

    // Two entries, one of each direction. The database already refuses
    // anything else via uq_ledger_one_entry_per_direction; this catches the
    // case where the insert somehow wrote fewer than two rows.
    if (entries.length !== 2 || !debitId || !creditId) {
      throw new Error(
        `A completed transfer must have exactly one DEBIT and one CREDIT, got ${entries.length}.`,
      )
    }

    return {
      id: transferRow.id,
      status: 'COMPLETED',
      amountMinor: command.amountMinor,
      currency: command.currency,
      note: command.note,
      failureCode: null,
      from: {
        id: sourceRow.cat_id,
        handle: sourceRow.handle,
        displayName: sourceRow.display_name,
      },
      to: {
        id: destinationRow.cat_id,
        handle: destinationRow.handle,
        displayName: destinationRow.display_name,
      },
      legs: [
        {
          id: debitId,
          accountId: source.id,
          direction: 'DEBIT',
          amountMinor: command.amountMinor,
          balanceAfterMinor: sourceAfter,
        },
        {
          id: creditId,
          accountId: destination.id,
          direction: 'CREDIT',
          amountMinor: command.amountMinor,
          balanceAfterMinor: destinationAfter,
        },
      ],
      createdAt: transferRow.created_at.toISOString(),
    }
  }

  /**
   * Lock both accounts, and read their balances while holding the locks.
   *
   * ## Why the lock is needed at all
   *
   * READ COMMITTED - Postgres's default, and ours - lets two transactions read
   * the same balance at the same moment. That is the lost update bug:
   *
   *     Whiskers has 1000.
   *     A reads 1000.   B reads 1000.
   *     A: "600 <= 1000, fine."   B: "600 <= 1000, fine."
   *     A writes 400.   B writes 400.
   *     1200 treats left an account that held 1000.
   *
   * `FOR UPDATE` makes the second transaction wait at the door. When it gets
   * in, it reads the real 400 and correctly refuses.
   *
   * ## Why ORDER BY is not decoration
   *
   * Without it, two transfers in opposite directions deadlock:
   *
   *     whiskers -> mittens   locks whiskers, waits for mittens
   *     mittens -> whiskers   locks mittens,  waits for whiskers
   *
   * Both wait forever; Postgres kills one with error 40P01. That is not a
   * theoretical risk - two psql sessions doing it in request order produce
   * `ERROR: deadlock detected` every time.
   *
   * With `ORDER BY a.id`, every transaction takes locks in the same global
   * order, so no cycle can form. The query plan shows why it works:
   *
   *     LockRows            <- locks are taken here...
   *       ->  Sort          <- ...after the rows have been put in id order
   *
   * This is the difference between "deadlock is rare" and "deadlock cannot
   * happen here".
   *
   * ## Why this is two queries and not one
   *
   * The obvious single query is:
   *
   *     WHERE a.currency = $1 AND (a.cat_id = $2 OR c.handle = $3)
   *     ORDER BY a.id FOR UPDATE OF a
   *
   * It is correct, and it is a trap. The OR spans two tables, so Postgres can
   * use neither `uq_accounts_cat_currency` nor `uq_cats_handle`. Measured on
   * 50,004 accounts:
   *
   *     Seq Scan on accounts  (actual rows=50005)
   *     Rows Removed by Join Filter: 50003
   *     Buffers: shared hit=1091
   *
   * A full table scan on every single transfer, to find two rows.
   *
   * So: resolve the two ids first, with two plain indexed lookups, then lock
   * them by primary key. Account ids never change, so resolving them outside
   * the lock is safe - the balances are read under the lock, and those are the
   * only values the decision depends on.
   */
  private async lockBothAccounts(
    manager: EntityManager,
    command: TransferCommand,
  ): Promise<{
    source: AccountSnapshot
    destination: AccountSnapshot
    sourceRow: LockedAccountRow
    destinationRow: LockedAccountRow
  }> {
    // Step 1: find the two account ids. Each branch is a single index lookup -
    // uq_accounts_cat_currency for the sender, uq_cats_handle for the payee.
    const found = returnedRows<{ role: 'source' | 'destination'; id: string }>(
      await manager.query(
        `SELECT 'source' AS role, a.id
           FROM accounts a
          WHERE a.cat_id = $1 AND a.currency = $3
         UNION ALL
         SELECT 'destination' AS role, a.id
           FROM accounts a
           JOIN cats c ON c.id = a.cat_id
          WHERE c.handle = $2 AND a.currency = $3`,
        [command.senderCatId, command.toHandle, TREAT],
      ),
    )

    const sourceId = found.find((row) => row.role === 'source')?.id
    const destinationId = found.find((row) => row.role === 'destination')?.id

    if (!sourceId) {
      throw new AppError('ACCOUNT_NOT_FOUND', 'You do not have a treat wallet.')
    }

    if (!destinationId) {
      // Handles are public - GET /v1/cats lists them - so saying "no such cat"
      // gives nothing away and saves the sender guessing.
      throw new AppError('ACCOUNT_NOT_FOUND', `No cat with the handle ${command.toHandle}.`)
    }

    if (sourceId === destinationId) {
      // Caught before the lock, because locking one row twice in a statement
      // is a different and more confusing failure than simply saying no.
      throw new AppError('SELF_TRANSFER_NOT_ALLOWED', 'A cat cannot send treats to itself.')
    }

    // Step 2: the lock. By primary key, in id order.
    const rows = returnedRows<LockedAccountRow>(
      await manager.query(
        `SELECT a.id, a.cat_id, a.currency, a.kind, a.balance_minor,
                c.handle, c.display_name
         FROM accounts a
         JOIN cats c ON c.id = a.cat_id
         WHERE a.id = ANY($1::uuid[])
         ORDER BY a.id
         FOR UPDATE OF a`,
        [[sourceId, destinationId]],
      ),
    )

    const sourceRow = rows.find((row) => row.id === sourceId)
    const destinationRow = rows.find((row) => row.id === destinationId)

    if (!sourceRow || !destinationRow) {
      // Only reachable if an account vanished between the two queries, which
      // ON DELETE RESTRICT makes impossible. Checked anyway, because "cannot
      // happen" and "is not checked" is how a NULL reaches a money column.
      throw new AppError('ACCOUNT_NOT_FOUND', 'One of those wallets no longer exists.')
    }

    return {
      source: toSnapshot(sourceRow),
      destination: toSnapshot(destinationRow),
      sourceRow,
      destinationRow,
    }
  }
}

/**
 * Turn a stored answer back into a response.
 *
 * A stored refusal is re-thrown as an AppError rather than returned as a body,
 * so it goes through the same exception filter as a fresh one. That keeps a
 * replayed error identical in shape to an original error, and gives it the
 * request id of the request that is reading it now.
 */
function replayStored(stored: StoredResponse): TransferOutcome {
  if (stored.status >= 400) {
    const body = stored.body as { code?: string; message?: string }
    throw new AppError(
      (body.code ?? 'TRANSFER_CONFLICT') as ApiErrorCode,
      body.message ?? 'That request was refused.',
    )
  }

  return {
    status: stored.status,
    body: stored.body as unknown as TransferResponse,
    replayed: true,
  }
}

function toSnapshot(row: LockedAccountRow): AccountSnapshot {
  return {
    id: row.id,
    catId: row.cat_id,
    currency: row.currency,
    kind: row.kind,
    balanceMinor: crumbsFromDatabase(row.balance_minor),
  }
}

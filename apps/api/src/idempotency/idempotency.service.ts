import { createHash } from 'node:crypto'

import { Injectable } from '@nestjs/common'
import type { EntityManager } from 'typeorm'

import { exactlyOneRow, returnedRows } from '../common/database/query-result'
import { isPostgresError, POSTGRES_ERROR_CODES } from '../common/errors/postgres-error'

export interface StoredResponse {
  status: number
  body: Record<string, unknown>
  transferId: string | null
  requestHash: string
}

interface KeyRow {
  request_hash: string
  transfer_id: string | null
  response_status: number
  response_body: Record<string, unknown>
}

/**
 * "I have already answered this request. Here is the same answer again."
 *
 * ## The problem it solves
 *
 * A cat taps Send. The request reaches us, the money moves, and the reply is
 * lost on a train tunnel. The phone shows a spinner, then an error. The cat
 * taps Send again.
 *
 * Without a key, that is two transfers. With one, the second request finds the
 * first request's answer and returns it unchanged - same status, same body,
 * same transfer id - and moves no money.
 *
 * The client sends `Idempotency-Key: <something unique to this attempt>`.
 *
 * ## The three cases
 *
 *   new key                    do the work, store the answer
 *   same key, same request     return the stored answer, do nothing
 *   same key, DIFFERENT request   409. That is a client bug, and answering it
 *                                 with either result would be worse than
 *                                 refusing.
 *
 * That third case is why the body hash is stored. Without it, a client that
 * reuses a key for a genuinely different payment gets the first payment's
 * receipt and believes the second one happened.
 */
@Injectable()
export class IdempotencyService {
  /**
   * A SHA-256 of the request, as 64 lowercase hex characters.
   *
   * The value hashed is the **normalised** request - after validation, with
   * defaults filled in - not the raw bytes. Two bodies that mean exactly the
   * same thing should hash the same:
   *
   *     { "toHandle": "@mittens", "amountMinor": 100 }
   *     { "amountMinor": 100, "toHandle": "@mittens", "currency": "TREAT" }
   *
   * Those are one request typed two ways. Hashing raw bytes would call them
   * different and refuse the retry, which helps nobody. Hashing the normalised
   * form still catches the case that matters - a different payee, or a
   * different amount, under the same key.
   */
  hashRequest(request: Record<string, unknown>): string {
    return createHash('sha256').update(canonicalJson(request)).digest('hex')
  }

  /** Look up a previous answer. Must be called with a transactional manager. */
  async find(manager: EntityManager, catId: string, key: string): Promise<StoredResponse | null> {
    const rows = returnedRows<KeyRow>(
      await manager.query(
        `SELECT request_hash, transfer_id, response_status, response_body
         FROM idempotency_keys
         WHERE cat_id = $1 AND key = $2`,
        [catId, key],
      ),
    )

    const row = rows[0]
    if (!row) return null

    return {
      status: row.response_status,
      body: row.response_body,
      transferId: row.transfer_id,
      requestHash: row.request_hash,
    }
  }

  /**
   * Remember the answer.
   *
   * Called inside the SAME transaction that moved the money. That is the whole
   * point: if the commit fails, the key is not saved either, so a retry does
   * real work instead of replaying an answer to something that never happened.
   */
  async save(
    manager: EntityManager,
    input: {
      catId: string
      key: string
      requestHash: string
      transferId: string | null
      status: number
      body: Record<string, unknown>
    },
  ): Promise<void> {
    await manager.query(
      `INSERT INTO idempotency_keys
         (cat_id, key, request_hash, transfer_id, response_status, response_body)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        input.catId,
        input.key,
        input.requestHash,
        input.transferId,
        input.status,
        JSON.stringify(input.body),
      ],
    )
  }

  /**
   * Delete keys older than a day.
   *
   * Keys expire; transfers never do. That difference in lifetime is the main
   * reason this is its own table rather than a column on `transfers` - here we
   * can delete freely, and there we must never delete at all.
   *
   * 24 hours is Stripe's window. Long enough for any real retry, short enough
   * that the table does not grow forever.
   *
   * Served by `ix_idempotency_keys_created_at`.
   */
  async deleteExpired(manager: EntityManager, olderThanHours = 24): Promise<number> {
    const result = exactlyOneRow<{ deleted: number }>(
      await manager.query(
        `WITH removed AS (
           DELETE FROM idempotency_keys
           WHERE created_at < now() - ($1 || ' hours')::interval
           RETURNING 1
         )
         SELECT count(*)::int AS deleted FROM removed`,
        [olderThanHours],
      ),
      'delete expired idempotency keys',
    )

    return result.deleted
  }
}

/** True when this error is another request having claimed the same key first. */
export function isDuplicateKeyError(error: unknown): boolean {
  return (
    isPostgresError(error) &&
    error.code === POSTGRES_ERROR_CODES.UNIQUE_VIOLATION &&
    error.constraint === 'pk_idempotency_keys'
  )
}

/**
 * JSON with the keys in a fixed order, so the same request always hashes the
 * same way.
 *
 * `JSON.stringify` keeps whatever order the object happens to have, so
 * `{a:1,b:2}` and `{b:2,a:1}` produce different text and therefore different
 * hashes - and a perfectly valid retry would be refused as a conflict.
 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }

  if (Array.isArray(value)) {
    // Order matters in an array - [1,2] is not [2,1] - so it is kept.
    return `[${value.map(canonicalJson).join(',')}]`
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([entryKey, entryValue]) => `${JSON.stringify(entryKey)}:${canonicalJson(entryValue)}`)

  return `{${entries.join(',')}}`
}

export { canonicalJson }

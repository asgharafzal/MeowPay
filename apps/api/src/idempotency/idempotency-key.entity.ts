import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm'

/**
 * "I have already answered this request. Here is the same answer again."
 *
 * The primary key is the pair (cat_id, key). That does two jobs:
 *   1. one row per key per cat, so a replay finds the stored answer
 *   2. two requests carrying the same key at the same moment cannot both
 *      insert - the second one waits, then sees the first one's row
 *
 * This lives in its own table, not as a column on `transfers`, because:
 *   - it stores HTTP facts (a body hash, a status code, a response body),
 *     which are not facts about money
 *   - keys are deleted after 24 hours; transfers are kept forever
 *   - a failed request has no transfer row to hang the key on
 */
@Entity('idempotency_keys')
export class IdempotencyKey {
  @PrimaryColumn({ name: 'cat_id', type: 'uuid' })
  catId!: string

  @PrimaryColumn({ type: 'text' })
  key!: string

  /** SHA-256 of the request body, as 64 lowercase hex characters. */
  @Column({ name: 'request_hash', type: 'text' })
  requestHash!: string

  /** Null when the request did not create a transfer. */
  @Column({ name: 'transfer_id', type: 'uuid', nullable: true })
  transferId!: string | null

  @Column({ name: 'response_status', type: 'int' })
  responseStatus!: number

  @Column({ name: 'response_body', type: 'jsonb' })
  responseBody!: Record<string, unknown>

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date
}

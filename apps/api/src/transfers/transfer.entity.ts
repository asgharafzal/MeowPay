import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm'

import { Account } from '../accounts/account.entity'
import { bigintTransformer } from '../common/database/bigint.transformer'
import { LedgerEntry } from './ledger-entry.entity'

export type TransferStatus = 'COMPLETED' | 'FAILED'

/**
 * One instruction: "move this much from here to there".
 *
 * A COMPLETED transfer always has exactly two ledger entries.
 * A FAILED transfer always has zero - the money never moved, we only kept a
 * record that someone tried, so it can be shown in their history and so a
 * retry with the same idempotency key gets the same answer back.
 */
@Entity('transfers')
export class Transfer {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'source_account_id', type: 'uuid' })
  sourceAccountId!: string

  @ManyToOne(() => Account, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'source_account_id' })
  sourceAccount?: Account

  @Column({ name: 'destination_account_id', type: 'uuid' })
  destinationAccountId!: string

  @ManyToOne(() => Account, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'destination_account_id' })
  destinationAccount?: Account

  /** Crumbs. Always greater than zero - the database refuses anything else. */
  @Column({ name: 'amount_minor', type: 'bigint', transformer: bigintTransformer })
  amountMinor!: number

  @Column({ type: 'text' })
  currency!: string

  @Column({ type: 'text' })
  status!: TransferStatus

  /** Set only when status is FAILED, e.g. `INSUFFICIENT_FUNDS`. */
  @Column({ name: 'failure_code', type: 'text', nullable: true })
  failureCode!: string | null

  /** A short message from the sender. Optional. */
  @Column({ type: 'text', nullable: true })
  note!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @OneToMany(() => LedgerEntry, (entry) => entry.transfer)
  ledgerEntries?: LedgerEntry[]
}

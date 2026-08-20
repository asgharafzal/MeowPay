import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'

import { Account } from '../accounts/account.entity'
import { bigintTransformer } from '../common/database/bigint.transformer'
import { Transfer } from './transfer.entity'

/** DEBIT = money left this account. CREDIT = money arrived in this account. */
export type LedgerDirection = 'DEBIT' | 'CREDIT'

/**
 * The book. This is the truth about money in MeowPay.
 *
 * Append-only. Nothing here is ever updated or deleted - the database has
 * triggers that refuse both. A mistake is fixed by writing a new, opposite
 * pair of entries, exactly like a real accounting book where you do not rub
 * out a line, you write a correction underneath.
 */
@Entity('ledger_entries')
export class LedgerEntry {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'transfer_id', type: 'uuid' })
  transferId!: string

  @ManyToOne(() => Transfer, (transfer) => transfer.ledgerEntries, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'transfer_id' })
  transfer?: Transfer

  @Column({ name: 'account_id', type: 'uuid' })
  accountId!: string

  @ManyToOne(() => Account, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'account_id' })
  account?: Account

  @Column({ type: 'text' })
  direction!: LedgerDirection

  /** Always positive. Which way the money went is the `direction`, not a minus sign. */
  @Column({ name: 'amount_minor', type: 'bigint', transformer: bigintTransformer })
  amountMinor!: number

  /**
   * What this account's balance became right after this entry.
   *
   * Stamping it here means any single row can be checked on its own, without
   * replaying the whole history to find out what the balance should have been.
   */
  @Column({ name: 'balance_after', type: 'bigint', transformer: bigintTransformer })
  balanceAfter!: number

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date
}

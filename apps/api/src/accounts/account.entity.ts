import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm'

import { Cat } from '../cats/cat.entity'
import { bigintTransformer } from '../common/database/bigint.transformer'

/**
 * ISSUER exists to answer a question most take-homes skip: where did the
 * money come from?
 *
 * In double-entry book-keeping every credit needs a matching debit. If we just
 * set a cat's balance to 500 treats out of thin air, the books do not add up
 * and the reconciliation test is a lie.
 *
 * So there is one ISSUER account. It hands out the opening balances through
 * real transfers, and it is allowed to go negative - which is exactly right.
 * A negative issuer balance of -850.00 means "850.00 treats exist in the world".
 */
export type AccountKind = 'CUSTOMER' | 'ISSUER'

@Entity('accounts')
export class Account {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'cat_id', type: 'uuid' })
  catId!: string

  @ManyToOne(() => Cat, (cat) => cat.accounts, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'cat_id' })
  cat?: Cat

  /** Only 'TREAT' today. The column exists so adding a second one is not a rewrite. */
  @Column({ type: 'text' })
  currency!: string

  @Column({ type: 'text' })
  kind!: AccountKind

  /**
   * The balance in crumbs. 1 treat = 100 crumbs.
   *
   * This is a cached total. The ledger is the truth. We keep this column so a
   * balance read is one row instead of adding up a lifetime of history, and we
   * prove the two agree with a reconciliation test.
   */
  @Column({ name: 'balance_minor', type: 'bigint', transformer: bigintTransformer })
  balanceMinor!: number

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date
}

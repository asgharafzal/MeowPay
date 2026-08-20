import { Column, CreateDateColumn, Entity, OneToMany, PrimaryGeneratedColumn } from 'typeorm'

import { Account } from '../accounts/account.entity'

/**
 * A cat. The person, not the wallet.
 *
 * `id` is what the code uses. `handle` is what a human types.
 * Keeping them apart means we can change the handle without breaking every
 * row that points at this cat.
 */
@Entity('cats')
export class Cat {
  // Filled by the database with uuidv7() - see the migration.
  @PrimaryGeneratedColumn('uuid')
  id!: string

  /** The public address, e.g. `@whiskers`. Unique, lowercase, no spaces. */
  @Column({ type: 'text', unique: true })
  handle!: string

  /** What we print on screen, e.g. `Whiskers`. Not unique - names repeat. */
  @Column({ name: 'display_name', type: 'text' })
  displayName!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @OneToMany(() => Account, (account) => account.cat)
  accounts?: Account[]
}

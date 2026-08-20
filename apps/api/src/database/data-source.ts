import 'reflect-metadata'

import { resolve } from 'node:path'

import { config as loadEnvFile } from 'dotenv'
import { DataSource } from 'typeorm'

import { Account } from '../accounts/account.entity'
import { Cat } from '../cats/cat.entity'
import { IdempotencyKey } from '../idempotency/idempotency-key.entity'
import { LedgerEntry } from '../transfers/ledger-entry.entity'
import { Transfer } from '../transfers/transfer.entity'

/**
 * A DataSource for the TypeORM command line, and for scripts like the seed.
 *
 * The running app does NOT use this - it builds its own connection through
 * Nest's DatabaseModule. This one exists because `typeorm migration:run` is a
 * plain command with no Nest around it.
 *
 * The settings come from the same .env either way, so the two cannot drift.
 */
loadEnvFile({ path: resolve(process.cwd(), '../../.env'), quiet: true })
loadEnvFile({ path: resolve(process.cwd(), '.env'), quiet: true })

export const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.POSTGRES_HOST ?? 'localhost',
  port: Number(process.env.POSTGRES_PORT ?? 5434),
  username: process.env.POSTGRES_USER ?? 'meowpay',
  password: process.env.POSTGRES_PASSWORD ?? 'meowpay',
  database: process.env.POSTGRES_DB ?? 'meowpay',

  entities: [Cat, Account, Transfer, LedgerEntry, IdempotencyKey],
  migrations: [resolve(__dirname, 'migrations/*.{ts,js}')],
  migrationsTableName: 'migrations',

  // Never. See the comment in database.module.ts.
  synchronize: false,
  logging: ['error', 'warn', 'migration'],
})

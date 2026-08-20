import 'reflect-metadata'

import { RequestMethod, type INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { getDataSourceToken } from '@nestjs/typeorm'
import request from 'supertest'
import type { DataSource } from 'typeorm'

import { AppModule } from '../../src/app.module'
import { seedDemoData, type SeededAccounts } from '../../src/database/seeds/seed-data'

/**
 * Boots the real application against the real database.
 *
 * Not a mock in sight, on purpose. The things this project has to get right -
 * row locks, transactions, constraints, the ledger adding up - live in
 * Postgres. A test that mocks the database proves the mock works.
 *
 * These tests therefore need `pnpm db:up` first. That is a real cost, and it
 * buys the only kind of evidence worth having here.
 */
export interface TestContext {
  app: INestApplication
  dataSource: DataSource
  seeded: SeededAccounts
  /** A supertest agent already pointed at the app. */
  http: () => request.Agent
  /** Wipe and reload the demo cats. Call in `beforeEach` to isolate tests. */
  reseed: () => Promise<void>
  close: () => Promise<void>
}

export async function createTestApp(): Promise<TestContext> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()

  const app = moduleRef.createNestApplication()

  // The same prefix rule as main.ts. If these two ever drift, every test URL
  // is wrong in a way that looks like a routing bug.
  app.setGlobalPrefix('v1', { exclude: [{ path: 'healthz', method: RequestMethod.GET }] })

  await app.init()

  // Open a real port, once.
  //
  // Without this, supertest manages the listener itself: `request(server)`
  // sees a server that is not listening, calls `server.listen(0)`, and closes
  // it again when that one request finishes. With twenty concurrent requests,
  // the first to finish tears the socket down under the other nineteen -
  // which shows up as `read ECONNRESET`.
  //
  // The nasty part is what happens on the server. The client has gone, but the
  // handler keeps running, so a transfer transaction is still committing after
  // the test has moved on - and the next test's TRUNCATE deadlocks against it.
  // A whole afternoon of "flaky database deadlocks" that were never about the
  // database.
  await app.listen(0)

  const dataSource = app.get<DataSource>(getDataSourceToken())

  const context: Partial<TestContext> = {
    app,
    dataSource,
    // One agent against the already-listening server, so supertest never
    // starts or stops it.
    http: () => request(app.getHttpServer() as Parameters<typeof request>[0]),
    reseed: async () => {
      context.seeded = await seedDemoData(dataSource)
    },
    close: async () => {
      await app.close()
    },
  }

  context.seeded = await seedDemoData(dataSource)

  return context as TestContext
}

/**
 * Recompute every balance from the ledger and check it matches the cached
 * `balance_minor` column.
 *
 * This is the test that makes the cached balance safe to keep. Without it,
 * "the balance column and the ledger agree" is a hope.
 *
 * Returns the accounts that disagree - so an empty array is a pass.
 */
export async function findReconciliationMismatches(
  dataSource: DataSource,
): Promise<Array<{ handle: string; cached: string; from_ledger: string }>> {
  return (await dataSource.query(`
    SELECT c.handle,
           a.balance_minor AS cached,
           COALESCE(SUM(CASE WHEN l.direction = 'CREDIT' THEN l.amount_minor
                             ELSE -l.amount_minor END), 0) AS from_ledger
    FROM accounts a
    JOIN cats c ON c.id = a.cat_id
    LEFT JOIN ledger_entries l ON l.account_id = a.id
    GROUP BY c.handle, a.balance_minor
    HAVING a.balance_minor <> COALESCE(SUM(CASE WHEN l.direction = 'CREDIT' THEN l.amount_minor
                                                ELSE -l.amount_minor END), 0)
  `)) as Array<{ handle: string; cached: string; from_ledger: string }>
}

/**
 * Total debits minus total credits across the entire ledger.
 *
 * Must always be exactly 0. Anything else means money was created or destroyed
 * somewhere, which is the one bug a payments system may never have.
 */
export async function ledgerImbalance(dataSource: DataSource): Promise<number> {
  const rows = (await dataSource.query(`
    SELECT COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor
                             ELSE -amount_minor END), 0) AS imbalance
    FROM ledger_entries
  `)) as Array<{ imbalance: string }>

  return Number(rows[0]?.imbalance ?? 0)
}

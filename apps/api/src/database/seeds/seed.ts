import 'reflect-metadata'

import type { EntityManager } from 'typeorm'

import { exactlyOneRow } from '../../common/database/query-result'
import { AppDataSource } from '../data-source'
import { resetDatabase } from '../reset'

/**
 * Demo data for MeowPay.
 *
 * The interesting part of this file is where the money comes from.
 *
 * The easy way to seed a payments app is `UPDATE accounts SET balance = 50000`.
 * It is also wrong. In double-entry book-keeping every credit needs a matching
 * debit, and a balance that appeared from nowhere has no matching debit. The
 * reconciliation test would then be checking a number against a ledger that
 * never explains it - a test that passes while proving nothing.
 *
 * So MeowPay has one ISSUER account, @treasury, and every opening balance is a
 * real transfer out of it, written with the same two ledger entries as any
 * other transfer. When the seed finishes:
 *
 *   - every crumb any cat holds can be traced back to a transfer
 *   - total DEBITs equal total CREDITs across the whole table
 *   - @treasury sits at -850.00 treats, which is exactly what
 *     "850.00 treats exist in this system" looks like
 */

// 1 treat = 100 crumbs, the same way 1 rupee = 100 paisa.
// Phase 3 replaces this with the shared Money helper.
const CRUMBS_PER_TREAT = 100
const treats = (whole: number): number => Math.round(whole * CRUMBS_PER_TREAT)

const formatTreats = (crumbs: number): string => {
  const sign = crumbs < 0 ? '-' : ''
  const abs = Math.abs(crumbs)
  return `${sign}${Math.floor(abs / CRUMBS_PER_TREAT)}.${String(abs % CRUMBS_PER_TREAT).padStart(2, '0')}`
}

interface SeedCat {
  handle: string
  displayName: string
  openingTreats: number
}

const CATS: SeedCat[] = [
  { handle: '@whiskers', displayName: 'Whiskers', openingTreats: 500 },
  { handle: '@mittens', displayName: 'Mittens', openingTreats: 250 },
  { handle: '@shadow', displayName: 'Shadow', openingTreats: 100 },
  // Luna starts empty on purpose: she is who we send to, and who we use to
  // check that sending with no treats is refused.
  { handle: '@luna', displayName: 'Luna', openingTreats: 0 },
]

async function createCatWithAccount(
  manager: EntityManager,
  handle: string,
  displayName: string,
  kind: 'CUSTOMER' | 'ISSUER',
): Promise<string> {
  const cat = exactlyOneRow<{ id: string }>(
    await manager.query(`INSERT INTO cats (handle, display_name) VALUES ($1, $2) RETURNING id`, [
      handle,
      displayName,
    ]),
    `create cat ${handle}`,
  )

  const account = exactlyOneRow<{ id: string }>(
    await manager.query(
      `INSERT INTO accounts (cat_id, currency, kind, balance_minor)
       VALUES ($1, 'TREAT', $2, 0) RETURNING id`,
      [cat.id, kind],
    ),
    `create account for ${handle}`,
  )

  return account.id
}

/**
 * Move money the same way the real service will: one transfer row, two ledger
 * entries, both balances updated, all inside one transaction.
 *
 * `RETURNING balance_minor` gives us the balance straight after the update, so
 * we can stamp `balance_after` on the ledger entry without a second read.
 */
async function issueOpeningBalance(
  manager: EntityManager,
  issuerAccountId: string,
  destinationAccountId: string,
  amountMinor: number,
): Promise<void> {
  const transfer = exactlyOneRow<{ id: string }>(
    await manager.query(
      `INSERT INTO transfers
         (source_account_id, destination_account_id, amount_minor, currency, status, note)
       VALUES ($1, $2, $3, 'TREAT', 'COMPLETED', 'Opening balance')
       RETURNING id`,
      [issuerAccountId, destinationAccountId, amountMinor],
    ),
    'create opening transfer',
  )

  const source = exactlyOneRow<{ balance_minor: string }>(
    await manager.query(
      `UPDATE accounts SET balance_minor = balance_minor - $1 WHERE id = $2
       RETURNING balance_minor`,
      [amountMinor, issuerAccountId],
    ),
    'debit issuer',
  )

  const destination = exactlyOneRow<{ balance_minor: string }>(
    await manager.query(
      `UPDATE accounts SET balance_minor = balance_minor + $1 WHERE id = $2
       RETURNING balance_minor`,
      [amountMinor, destinationAccountId],
    ),
    'credit destination',
  )

  await manager.query(
    `INSERT INTO ledger_entries (transfer_id, account_id, direction, amount_minor, balance_after)
     VALUES ($1, $2, 'DEBIT',  $3, $4),
            ($1, $5, 'CREDIT', $3, $6)`,
    [
      transfer.id,
      issuerAccountId,
      amountMinor,
      source.balance_minor,
      destinationAccountId,
      destination.balance_minor,
    ],
  )
}

async function main(): Promise<void> {
  await AppDataSource.initialize()

  try {
    await resetDatabase(AppDataSource)

    await AppDataSource.transaction(async (manager) => {
      const issuerAccountId = await createCatWithAccount(
        manager,
        '@treasury',
        'MeowPay Treasury',
        'ISSUER',
      )

      for (const cat of CATS) {
        const accountId = await createCatWithAccount(
          manager,
          cat.handle,
          cat.displayName,
          'CUSTOMER',
        )

        if (cat.openingTreats > 0) {
          await issueOpeningBalance(manager, issuerAccountId, accountId, treats(cat.openingTreats))
        }
      }
    })

    const rows: Array<{
      handle: string
      display_name: string
      kind: string
      balance_minor: string
      account_id: string
    }> = await AppDataSource.query(`
      SELECT c.handle, c.display_name, a.kind, a.balance_minor, a.id AS account_id
      FROM accounts a JOIN cats c ON c.id = a.cat_id
      ORDER BY a.kind DESC, a.balance_minor DESC
    `)

    console.log('\nSeeded MeowPay\n')
    console.log('  handle      name               kind      balance   account id')
    console.log('  ' + '-'.repeat(78))
    for (const row of rows) {
      console.log(
        `  ${row.handle.padEnd(11)} ${row.display_name.padEnd(18)} ${row.kind.padEnd(9)} ` +
          `${formatTreats(Number(row.balance_minor)).padStart(8)}   ${row.account_id}`,
      )
    }
    console.log('')
  } finally {
    await AppDataSource.destroy()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})

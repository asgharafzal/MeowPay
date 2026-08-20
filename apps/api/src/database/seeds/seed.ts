import 'reflect-metadata'

import { AppDataSource } from '../data-source'
import { formatTreats, seedDemoData } from './seed-data'

/**
 * `pnpm db:seed` - the command line wrapper.
 *
 * The seeding itself lives in seed-data.ts so the integration tests can call
 * the same function. Tests that build their own fixtures drift away from the
 * data a reviewer actually sees; these cannot.
 */
async function main(): Promise<void> {
  await AppDataSource.initialize()

  try {
    await seedDemoData(AppDataSource)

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

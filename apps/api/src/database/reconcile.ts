import 'reflect-metadata'

import { AppDataSource } from './data-source'
import { failedInvariants, runInvariants } from './invariants'

/**
 * `pnpm db:reconcile`
 *
 * Checks the books and says so out loud. Exits non-zero if anything is wrong,
 * so it can be wired into CI or a nightly job without any extra code.
 *
 * The point of shipping this as a command, rather than only as a test, is that
 * a reviewer can run it against a database we have never seen - after clicking
 * around the web app, after a crash, after anything.
 */
async function main(): Promise<void> {
  await AppDataSource.initialize()

  try {
    const results = await runInvariants(AppDataSource)
    const failures = failedInvariants(results)

    console.log('')
    console.log('  MeowPay reconciliation')
    console.log('  ' + '-'.repeat(72))

    for (const result of results) {
      const ok = result.problems.length === 0
      console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${result.name}`)
      console.log(`        ${result.question}`)

      if (!ok) {
        console.log(`        ${result.consequence}`)
        for (const problem of result.problems.slice(0, 5)) {
          console.log(`        -> ${JSON.stringify(problem)}`)
        }
        if (result.problems.length > 5) {
          console.log(`        -> and ${result.problems.length - 5} more`)
        }
      }
    }

    const counts: Array<Record<string, number>> = await AppDataSource.query(`
      SELECT (SELECT count(*) FROM cats)::int            AS cats,
             (SELECT count(*) FROM accounts)::int        AS accounts,
             (SELECT count(*) FROM transfers)::int       AS transfers,
             (SELECT count(*) FROM ledger_entries)::int  AS ledger_entries,
             (SELECT count(*) FROM idempotency_keys)::int AS idempotency_keys
    `)

    console.log('  ' + '-'.repeat(72))
    console.log(
      '  ' +
        Object.entries(counts[0] ?? {})
          .map(([table, n]) => `${table}: ${n}`)
          .join('   '),
    )
    console.log('')

    if (failures.length > 0) {
      console.log(`  ${failures.length} of ${results.length} checks FAILED.`)
      console.log('')
      process.exitCode = 1
      return
    }

    console.log(`  All ${results.length} checks passed. The books are sound.`)
    console.log('')
  } finally {
    await AppDataSource.destroy()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})

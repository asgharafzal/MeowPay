import type { DataSource } from 'typeorm'

/**
 * Empty every table, for seeds and tests.
 *
 * `ledger_entries` has triggers that refuse UPDATE, DELETE and TRUNCATE. That
 * is the point of them. So this helper has to switch them off, wipe, and
 * switch them back on - inside one transaction, so a crash in the middle
 * cannot leave the wall down.
 *
 * Having to write these three extra lines is a feature, not an annoyance. It
 * means nobody clears the ledger by accident. You have to say so out loud.
 */
export async function resetDatabase(dataSource: DataSource): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('resetDatabase() refuses to run with NODE_ENV=production.')
  }

  await dataSource.transaction(async (manager) => {
    await manager.query(`ALTER TABLE ledger_entries DISABLE TRIGGER USER;`)
    try {
      // One statement, so the foreign keys between these tables never block us.
      await manager.query(`
        TRUNCATE TABLE idempotency_keys, ledger_entries, transfers, accounts, cats
        RESTART IDENTITY CASCADE;
      `)
    } finally {
      await manager.query(`ALTER TABLE ledger_entries ENABLE TRIGGER USER;`)
    }
  })
}

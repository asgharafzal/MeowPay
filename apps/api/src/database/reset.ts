import type { DataSource } from 'typeorm'

import { retryOnLockConflict } from '../common/database/retry'

/**
 * Empty every table, for seeds and tests.
 *
 * ## Why this is not as simple as TRUNCATE
 *
 * `ledger_entries` has triggers that refuse UPDATE, DELETE and TRUNCATE. That
 * is the point of them. So a wipe has to switch them off first.
 *
 * ## The obvious way to do that is wrong
 *
 * The first version of this used:
 *
 *     ALTER TABLE ledger_entries DISABLE TRIGGER USER;
 *     TRUNCATE TABLE idempotency_keys, ledger_entries, transfers, accounts, cats;
 *     ALTER TABLE ledger_entries ENABLE TRIGGER USER;
 *
 * It deadlocked against real transfers. Postgres said exactly why:
 *
 *     Process A waits for AccessExclusiveLock on relation 16426; blocked by B.
 *     Process B waits for RowExclusiveLock on relation 16457; blocked by A.
 *     Process A: TRUNCATE TABLE idempotency_keys, ledger_entries, ...
 *     Process B: INSERT INTO transfers ...
 *
 * `ALTER TABLE` takes an ACCESS EXCLUSIVE lock on `ledger_entries`, and then
 * TRUNCATE goes asking for locks on four more tables while still holding it.
 * A transfer that already holds one of those, and now wants `ledger_entries`,
 * closes the circle.
 *
 * That is the same mistake the transfer path is built to avoid - holding a
 * partial set of locks while reaching for the rest - made here in a test
 * helper. Lock ordering is not a rule for the interesting code only.
 *
 * ## The fix
 *
 * `session_replication_role = 'replica'` turns off ordinary triggers for this
 * transaction and takes **no table lock at all**. So TRUNCATE is the only
 * statement acquiring locks, and it takes all of them in one go, atomically.
 * There is no window where we hold some and want others.
 *
 * `SET LOCAL` also means the setting is undone on commit or rollback, so it
 * cannot leak onto the next request that picks up this pooled connection - and
 * there is no `finally` block that has to remember to put the wall back up.
 */
export async function resetDatabase(dataSource: DataSource): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('resetDatabase() refuses to run with NODE_ENV=production.')
  }

  await retryOnLockConflict(() =>
    dataSource.transaction(async (manager) => {
      // Needs a superuser or a role granted this setting. The Postgres
      // container's default user is one; a production role would not be, which
      // is a second reason this can never run there.
      await manager.query(`SET LOCAL session_replication_role = 'replica'`)

      // One statement, so every table is locked at the same moment and the
      // foreign keys between them never block us.
      await manager.query(`
        TRUNCATE TABLE idempotency_keys, ledger_entries, transfers, accounts, cats
        RESTART IDENTITY CASCADE
      `)
    }),
  )
}

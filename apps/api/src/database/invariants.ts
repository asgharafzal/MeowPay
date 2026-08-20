import type { DataSource, EntityManager } from 'typeorm'

/**
 * The rules that must be true about MeowPay's money, at all times, no matter
 * what happened before.
 *
 * Every check below is a query that returns the rows that are WRONG. An empty
 * result is a pass. That shape matters: a check that returns a count can only
 * say "something is broken", while one that returns rows says which account,
 * which transfer, and by how much.
 *
 * Banks run this kind of thing nightly and call it reconciliation. We run it
 * in the test suite after every burst of concurrent transfers, and there is a
 * command - `pnpm db:reconcile` - so a reviewer can run it by hand against a
 * database we have never seen.
 */

export interface InvariantCheck {
  name: string
  /** What this proves, in one line. */
  question: string
  /** Why a failure here is serious. */
  consequence: string
  sql: string
}

export interface InvariantResult extends InvariantCheck {
  problems: Array<Record<string, unknown>>
}

export const INVARIANTS: InvariantCheck[] = [
  {
    name: 'balance matches the ledger',
    question: 'Does every cached balance equal the sum of the ledger entries for that account?',
    consequence:
      'The balance a cat sees would not be the balance the books can explain. ' +
      'This is the check that makes keeping a cached balance safe at all.',
    sql: `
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
    `,
  },
  {
    name: 'the books balance',
    question: 'Do total debits equal total credits across the whole ledger?',
    consequence: 'Treats were created out of nothing, or destroyed. The one bug we may never have.',
    sql: `
      SELECT SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE -amount_minor END) AS imbalance
      FROM ledger_entries
      HAVING SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE -amount_minor END) <> 0
    `,
  },
  {
    name: 'every completed transfer has two legs',
    question: 'Does each COMPLETED transfer have exactly one DEBIT and one CREDIT?',
    consequence:
      'A debit with no matching credit is money that left an account and arrived nowhere.',
    sql: `
      SELECT t.id,
             count(*) FILTER (WHERE l.direction = 'DEBIT')  AS debits,
             count(*) FILTER (WHERE l.direction = 'CREDIT') AS credits
      FROM transfers t
      LEFT JOIN ledger_entries l ON l.transfer_id = t.id
      WHERE t.status = 'COMPLETED'
      GROUP BY t.id
      HAVING count(*) FILTER (WHERE l.direction = 'DEBIT')  <> 1
          OR count(*) FILTER (WHERE l.direction = 'CREDIT') <> 1
    `,
  },
  {
    name: 'no failed transfer moved money',
    question: 'Do all FAILED transfers have zero ledger entries?',
    consequence:
      'A refused transfer that still moved treats is the worst possible outcome: ' +
      'the sender is told no and charged anyway.',
    sql: `
      SELECT t.id, t.failure_code, count(l.id) AS legs
      FROM transfers t
      JOIN ledger_entries l ON l.transfer_id = t.id
      WHERE t.status = 'FAILED'
      GROUP BY t.id, t.failure_code
    `,
  },
  {
    name: 'legs match their transfer',
    question:
      'Does every ledger entry carry the amount of its transfer, on one of its two accounts?',
    consequence:
      'The receipt and the ledger would disagree about what happened, ' +
      'or money would land in an account that was never part of the transfer.',
    sql: `
      SELECT l.id, l.amount_minor AS leg_amount, t.amount_minor AS transfer_amount, l.direction
      FROM ledger_entries l
      JOIN transfers t ON t.id = l.transfer_id
      WHERE l.amount_minor <> t.amount_minor
         OR (l.direction = 'DEBIT'  AND l.account_id <> t.source_account_id)
         OR (l.direction = 'CREDIT' AND l.account_id <> t.destination_account_id)
    `,
  },
  {
    name: 'the running balance is honest',
    question: 'Does every stamped balance_after equal the ledger replayed up to that point?',
    consequence:
      'Each entry records the balance the account reached. If that is wrong, ' +
      'every statement line is wrong, and nobody can audit a single transaction ' +
      'without replaying the whole history.',
    sql: `
      SELECT * FROM (
        SELECT l.account_id,
               l.id,
               l.balance_after AS stamped,
               SUM(CASE WHEN l.direction = 'CREDIT' THEN l.amount_minor ELSE -l.amount_minor END)
                 OVER (PARTITION BY l.account_id ORDER BY l.id
                       ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS replayed
        FROM ledger_entries l
      ) chain
      WHERE chain.stamped <> chain.replayed
    `,
  },
  {
    name: 'no customer is overdrawn',
    question: 'Is every CUSTOMER balance zero or more?',
    consequence:
      'A cat spent treats they did not have. The database CHECK should make this ' +
      'impossible, so a row here means the constraint itself was bypassed.',
    sql: `
      SELECT c.handle, a.balance_minor
      FROM accounts a JOIN cats c ON c.id = a.cat_id
      WHERE a.kind = 'CUSTOMER' AND a.balance_minor < 0
    `,
  },
  {
    name: 'only the issuer is negative',
    question: 'Is the issuer balance exactly minus the treats held by everyone else?',
    consequence:
      'The negative issuer balance IS the amount of money in the world. ' +
      'If it drifts, treats exist that nobody issued.',
    sql: `
      SELECT
        (SELECT COALESCE(SUM(balance_minor), 0) FROM accounts WHERE kind = 'ISSUER')   AS issued,
        (SELECT COALESCE(SUM(balance_minor), 0) FROM accounts WHERE kind = 'CUSTOMER') AS held
      WHERE (SELECT COALESCE(SUM(balance_minor), 0) FROM accounts) <> 0
    `,
  },
  {
    name: 'every idempotency key points at a real answer',
    question: 'Does each stored key have a status and a body we could actually replay?',
    consequence:
      'A retry would get an empty or malformed answer, which is worse than doing the work again.',
    sql: `
      SELECT cat_id, key, response_status
      FROM idempotency_keys
      WHERE response_status IS NULL
         OR response_body IS NULL
         OR response_body = 'null'::jsonb
         OR request_hash !~ '^[0-9a-f]{64}$'
    `,
  },
]

export async function runInvariants(
  runner: DataSource | EntityManager,
): Promise<InvariantResult[]> {
  const results: InvariantResult[] = []

  for (const check of INVARIANTS) {
    const problems: Array<Record<string, unknown>> = await runner.query(check.sql)
    results.push({ ...check, problems })
  }

  return results
}

/** The checks that found something wrong. Empty means the books are sound. */
export function failedInvariants(results: InvariantResult[]): InvariantResult[] {
  return results.filter((result) => result.problems.length > 0)
}

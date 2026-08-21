import { failedInvariants, runInvariants } from '../src/database/invariants'
import { createTestApp, type TestContext } from './support/test-app'

/**
 * The proofs.
 *
 * Everywhere else in this suite tests one behaviour at a time. This file does
 * the opposite: it makes a mess on purpose - hundreds of overlapping transfers,
 * refusals and retries - and then checks that the rules about money still hold.
 *
 * It also checks the checks. A reconciliation query that can never fail is
 * worse than none, because it is a green light that means nothing.
 */
describe('the books, under load', () => {
  let ctx: TestContext
  let handles: string[]
  let catIds: Record<string, string>

  beforeAll(async () => {
    ctx = await createTestApp()
  }, 30_000)

  afterAll(async () => {
    await ctx.close()
  })

  const expectBooksAreSound = async () => {
    const failures = failedInvariants(await runInvariants(ctx.dataSource))

    // Print what broke, not just that something did.
    expect(
      failures.map((failure) => ({ check: failure.name, problems: failure.problems.slice(0, 3) })),
    ).toEqual([])
  }

  describe('a storm of overlapping transfers', () => {
    const WAVES = 6
    const PER_WAVE = 15

    let outcomes: Record<string, number>

    beforeAll(async () => {
      await ctx.reseed()
      catIds = ctx.seeded.catIdsByHandle
      handles = ['@whiskers', '@mittens', '@shadow', '@luna']

      // A seeded generator, not Math.random. If this test ever fails, it fails
      // the same way on the next run, which is the difference between a bug
      // you can fix and a bug you can only wonder about.
      let state = 20260821
      const random = () => {
        state = (state * 1103515245 + 12345) % 2147483648
        return state / 2147483648
      }
      const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]!

      const counts: Record<string, number> = {}
      const record = (label: string) => {
        counts[label] = (counts[label] ?? 0) + 1
      }

      for (let wave = 0; wave < WAVES; wave++) {
        const requests = Array.from({ length: PER_WAVE }, (_, index) => {
          const fromHandle = pick(handles)
          let toHandle = pick(handles)
          while (toHandle === fromHandle) toHandle = pick(handles)

          const roll = random()
          // A deliberate mix: most transfers should work, some should be
          // refused for want of treats, and some should be retries of a
          // request already sent in this wave.
          const amountMinor = roll < 0.2 ? 900_000 : Math.max(1, Math.floor(random() * 3_000))
          const key = roll > 0.9 ? `storm-w${wave}-shared` : `storm-w${wave}-i${index}`

          return ctx
            .http()
            .post('/v1/transfers')
            .set('X-Cat-Id', catIds[fromHandle]!)
            .set('Idempotency-Key', key)
            .send({ toHandle, amountMinor, note: `storm ${wave}.${index}` })
        })

        const results = await Promise.all(requests)

        for (const result of results) {
          if (result.status === 201) {
            record(result.headers['idempotent-replay'] === 'true' ? 'replayed' : 'completed')
          } else {
            record((result.body as { code?: string }).code ?? `http-${result.status}`)
          }
        }

        // Checked after EVERY wave, not only at the end. If the books break, we
        // want to know which wave did it.
        await expectBooksAreSound()
      }

      outcomes = counts
    }, 120_000)

    it('actually did a meaningful amount of work', () => {
      // Printed because this is the evidence, not just a pass. A storm that
      // quietly did nothing would also pass every invariant.
      const total = Object.values(outcomes).reduce((sum, n) => sum + n, 0)
      console.log(`\n  ${WAVES} waves x ${PER_WAVE} concurrent requests = ${total} sent`)
      for (const [label, count] of Object.entries(outcomes).sort((a, b) => b[1] - a[1])) {
        console.log(`    ${String(count).padStart(3)}  ${label}`)
      }
      console.log('')

      // Guards against this whole test passing because nothing happened.
      expect(outcomes.completed ?? 0).toBeGreaterThan(30)
    })

    it('refused some transfers for want of treats', () => {
      expect(outcomes.INSUFFICIENT_FUNDS ?? 0).toBeGreaterThan(0)
    })

    it('replayed some retries instead of paying twice', () => {
      expect((outcomes.replayed ?? 0) + (outcomes.IDEMPOTENCY_KEY_CONFLICT ?? 0)).toBeGreaterThan(0)
    })

    it('answered every request with something we meant to say', () => {
      const expected = new Set([
        'completed',
        'replayed',
        'INSUFFICIENT_FUNDS',
        'IDEMPOTENCY_KEY_CONFLICT',
        'SELF_TRANSFER_NOT_ALLOWED',
        // LOCK_TIMEOUT belongs on this list, and it took a busy machine to
        // notice. Fifteen concurrent transfers among four cats means every
        // request wants the same two rows, and `SET LOCAL lock_timeout = '3s'`
        // eventually tells one of them to come back later.
        //
        // That is the design working, not failing: a 503 saying "busy" is a
        // far better answer than a request that holds a connection until
        // something else falls over. Under real load with real numbers of
        // accounts it is vanishingly rare - here it is engineered to happen.
        'LOCK_TIMEOUT',
        // Same reasoning: two transfers can still be told to retry if the
        // database decides to break a wait, and that answer is safe because
        // the transaction rolled back completely.
        'TRANSFER_CONFLICT',
      ])

      expect(Object.keys(outcomes).filter((code) => !expected.has(code))).toEqual([])
    })

    it('sheds load rather than losing money when it does', () => {
      // Whatever share of requests were turned away for contention, the
      // important part is what it did NOT do: no money moved for them. That is
      // checked by the invariants below, which run after every wave.
      const shed = (outcomes.LOCK_TIMEOUT ?? 0) + (outcomes.TRANSFER_CONFLICT ?? 0)
      const total = Object.values(outcomes).reduce((sum, n) => sum + n, 0)

      // A guard, not a target: if most of the storm were being turned away,
      // something is wrong with the locking rather than with the machine.
      expect(shed).toBeLessThan(total / 2)
    })

    it('leaves every rule about money intact', async () => {
      await expectBooksAreSound()
    })
  })

  describe('the ledger cannot be edited, even by us', () => {
    // The triggers from the migration, tested from the application - because a
    // constraint that only exists in a migration file is a claim, and a
    // constraint that refuses a live query is a fact.

    it('refuses an UPDATE', async () => {
      await expect(
        ctx.dataSource.query(
          `UPDATE ledger_entries SET amount_minor = 1
           WHERE id = (SELECT id FROM ledger_entries LIMIT 1)`,
        ),
      ).rejects.toThrow(/append-only/i)
    })

    it('refuses a DELETE', async () => {
      await expect(
        ctx.dataSource.query(
          `DELETE FROM ledger_entries WHERE id = (SELECT id FROM ledger_entries LIMIT 1)`,
        ),
      ).rejects.toThrow(/append-only/i)
    })

    it('refuses a TRUNCATE, which skips row triggers', async () => {
      // TRUNCATE removes rows without looking at them, so row-level triggers
      // never fire. Without its own statement-level trigger, the whole ledger
      // could be erased by one word.
      await expect(ctx.dataSource.query(`TRUNCATE ledger_entries CASCADE`)).rejects.toThrow(
        /append-only/i,
      )
    })

    it('says what to do instead', async () => {
      await expect(
        ctx.dataSource.query(
          `DELETE FROM ledger_entries WHERE id = (SELECT id FROM ledger_entries LIMIT 1)`,
        ),
      ).rejects.toThrow(/reversing pair/i)
    })
  })

  describe('the checks themselves', () => {
    // Testing the tests. Every check below is deliberately broken, and must be
    // caught. A reconciliation query that cannot fail is a green light that
    // means nothing.

    beforeEach(async () => {
      await ctx.reseed()
    })

    afterAll(async () => {
      await ctx.reseed()
    })

    /** Write past the append-only triggers, on purpose, to plant a fault. */
    const corrupt = async (sql: string): Promise<void> => {
      await ctx.dataSource.transaction(async (manager) => {
        await manager.query(`SET LOCAL session_replication_role = 'replica'`)
        await manager.query(sql)
      })
    }

    const failingChecks = async (): Promise<string[]> =>
      failedInvariants(await runInvariants(ctx.dataSource)).map((failure) => failure.name)

    it('starts from a clean bill of health', async () => {
      expect(await failingChecks()).toEqual([])
    })

    it('catches a balance quietly topped up', async () => {
      await corrupt(`UPDATE accounts SET balance_minor = balance_minor + 500
                     WHERE cat_id = (SELECT id FROM cats WHERE handle = '@whiskers')`)

      expect(await failingChecks()).toContain('balance matches the ledger')
    })

    it('catches a balance quietly reduced', async () => {
      await corrupt(`UPDATE accounts SET balance_minor = balance_minor - 100
                     WHERE cat_id = (SELECT id FROM cats WHERE handle = '@mittens')`)

      expect(await failingChecks()).toContain('balance matches the ledger')
    })

    it('catches treats created from nothing', async () => {
      await corrupt(`UPDATE ledger_entries SET amount_minor = amount_minor + 7
                     WHERE id = (SELECT id FROM ledger_entries WHERE direction = 'DEBIT'
                                 ORDER BY id LIMIT 1)`)

      expect(await failingChecks()).toContain('the books balance')
    })

    it('catches a tampered running balance', async () => {
      await corrupt(`UPDATE ledger_entries SET balance_after = balance_after + 1
                     WHERE id = (SELECT id FROM ledger_entries ORDER BY id DESC LIMIT 1)`)

      expect(await failingChecks()).toContain('the running balance is honest')
    })

    it('catches a transfer marked FAILED that moved money', async () => {
      await corrupt(`UPDATE transfers SET status = 'FAILED', failure_code = 'FAKE'
                     WHERE id = (SELECT id FROM transfers LIMIT 1)`)

      expect(await failingChecks()).toContain('no failed transfer moved money')
    })

    it('catches a completed transfer missing a leg', async () => {
      await corrupt(`DELETE FROM ledger_entries
                     WHERE id = (SELECT id FROM ledger_entries WHERE direction = 'CREDIT'
                                 ORDER BY id LIMIT 1)`)

      expect(await failingChecks()).toContain('every completed transfer has two legs')
    })

    it('catches an overdrawn customer', async () => {
      await corrupt(`ALTER TABLE accounts DROP CONSTRAINT ck_accounts_balance_not_negative`)
      await corrupt(`UPDATE accounts SET balance_minor = -1
                     WHERE cat_id = (SELECT id FROM cats WHERE handle = '@luna')`)

      expect(await failingChecks()).toContain('no customer is overdrawn')

      // Put the wall back before anything else runs.
      await corrupt(`UPDATE accounts SET balance_minor = 0
                     WHERE cat_id = (SELECT id FROM cats WHERE handle = '@luna')`)
      await corrupt(`ALTER TABLE accounts ADD CONSTRAINT ck_accounts_balance_not_negative
                     CHECK (kind = 'ISSUER' OR balance_minor >= 0)`)
    })

    it('catches a broken idempotency record', async () => {
      await corrupt(
        `ALTER TABLE idempotency_keys DROP CONSTRAINT ck_idempotency_request_hash_is_sha256`,
      )
      await corrupt(`INSERT INTO idempotency_keys
                       (cat_id, key, request_hash, response_status, response_body)
                     SELECT id, 'broken-key-here', 'not-a-real-hash', 201, '{}'
                     FROM cats WHERE handle = '@whiskers'`)

      expect(await failingChecks()).toContain('every idempotency key points at a real answer')

      await corrupt(`DELETE FROM idempotency_keys WHERE key = 'broken-key-here'`)
      await corrupt(`ALTER TABLE idempotency_keys ADD CONSTRAINT ck_idempotency_request_hash_is_sha256
                     CHECK (request_hash ~ '^[0-9a-f]{64}$')`)
    })
  })
})

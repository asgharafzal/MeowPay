import type { TransferResponse } from '@meowpay/shared'

import {
  createTestApp,
  findReconciliationMismatches,
  ledgerImbalance,
  type TestContext,
} from './support/test-app'

/**
 * The transfer itself.
 *
 * Against the real database, with real row locks. Needs Postgres running:
 * `pnpm db:up && pnpm db:migrate`.
 */
describe('POST /v1/transfers', () => {
  let ctx: TestContext
  let whiskers: string
  let mittens: string
  let luna: string

  const ids = () => {
    whiskers = ctx.seeded.catIdsByHandle['@whiskers']!
    mittens = ctx.seeded.catIdsByHandle['@mittens']!
    luna = ctx.seeded.catIdsByHandle['@luna']!
  }

  beforeAll(async () => {
    ctx = await createTestApp()
    ids()
  }, 30_000)

  afterAll(async () => {
    await ctx.close()
  })

  const send = (catId: string, body: Record<string, unknown>) =>
    ctx.http().post('/v1/transfers').set('X-Cat-Id', catId).send(body)

  const balanceOf = async (catId: string): Promise<number> => {
    const response = await ctx.http().get('/v1/me/account').set('X-Cat-Id', catId).expect(200)
    return response.body.balanceMinor as number
  }

  const countRows = async (table: 'transfers' | 'ledger_entries'): Promise<number> => {
    const rows = (await ctx.dataSource.query(`SELECT count(*)::int AS n FROM ${table}`)) as Array<{
      n: number
    }>
    return rows[0]!.n
  }

  describe('a transfer that works', () => {
    beforeAll(async () => {
      await ctx.reseed()
      ids()
    })

    it('moves exactly the amount, and nothing else', async () => {
      const response = await send(whiskers, { toHandle: '@mittens', amountMinor: 12_345 })

      expect(response.status).toBe(201)
      expect(await balanceOf(whiskers)).toBe(50_000 - 12_345)
      expect(await balanceOf(mittens)).toBe(25_000 + 12_345)
    })

    it('writes exactly two ledger entries, one each way', async () => {
      const response = await send(whiskers, { toHandle: '@luna', amountMinor: 500 })
      const transfer = response.body as TransferResponse

      expect(transfer.legs).toHaveLength(2)
      expect(transfer.legs.map((leg) => leg.direction)).toEqual(['DEBIT', 'CREDIT'])
      expect(transfer.legs[0]!.amountMinor).toBe(transfer.legs[1]!.amountMinor)
      expect(transfer.legs[0]!.accountId).not.toBe(transfer.legs[1]!.accountId)
    })

    it('stamps the balance each account reached, not a guess', async () => {
      const before = await balanceOf(whiskers)
      const response = await send(whiskers, { toHandle: '@luna', amountMinor: 700 })
      const transfer = response.body as TransferResponse

      expect(transfer.legs[0]!.balanceAfterMinor).toBe(before - 700)
      expect(await balanceOf(whiskers)).toBe(before - 700)
    })

    it('returns the finished transfer, so no second call is needed', async () => {
      const response = await send(whiskers, {
        toHandle: '@mittens',
        amountMinor: 250,
        note: 'for the fish',
      })

      expect(response.body).toMatchObject({
        status: 'COMPLETED',
        amountMinor: 250,
        currency: 'TREAT',
        note: 'for the fish',
        failureCode: null,
        from: { handle: '@whiskers' },
        to: { handle: '@mittens' },
      })
    })

    it('turns an empty note into no note, not into an empty string', async () => {
      const response = await send(whiskers, { toHandle: '@luna', amountMinor: 10, note: '   ' })

      expect((response.body as TransferResponse).note).toBeNull()
    })

    it('can be read back through the receipt endpoint', async () => {
      const created = await send(whiskers, { toHandle: '@mittens', amountMinor: 99 })
      const id = (created.body as TransferResponse).id

      const receipt = await ctx
        .http()
        .get(`/v1/transfers/${id}`)
        .set('X-Cat-Id', whiskers)
        .expect(200)

      expect(receipt.body.amountMinor).toBe(99)
      expect(receipt.body.legs).toHaveLength(2)
    })

    it('lets a cat spend their balance right down to zero', async () => {
      await ctx.reseed()
      ids()

      await send(whiskers, { toHandle: '@mittens', amountMinor: 50_000 }).expect(201)

      expect(await balanceOf(whiskers)).toBe(0)
    })

    it('leaves the books balanced', async () => {
      expect(await findReconciliationMismatches(ctx.dataSource)).toEqual([])
      expect(await ledgerImbalance(ctx.dataSource)).toBe(0)
    })
  })

  describe('a transfer that is refused', () => {
    beforeEach(async () => {
      await ctx.reseed()
      ids()
    })

    it('refuses more treats than the sender has, with 409', async () => {
      const response = await send(whiskers, { toHandle: '@mittens', amountMinor: 50_001 })

      expect(response.status).toBe(409)
      expect(response.body.code).toBe('INSUFFICIENT_FUNDS')
    })

    it('writes NOTHING when it refuses', async () => {
      // The failure that matters most. A transfer row with no ledger entries,
      // or a debit with no matching credit, is money quietly destroyed.
      const transfersBefore = await countRows('transfers')
      const ledgerBefore = await countRows('ledger_entries')

      await send(whiskers, { toHandle: '@mittens', amountMinor: 999_999 }).expect(409)

      expect(await countRows('transfers')).toBe(transfersBefore)
      expect(await countRows('ledger_entries')).toBe(ledgerBefore)
      expect(await balanceOf(whiskers)).toBe(50_000)
      expect(await balanceOf(mittens)).toBe(25_000)
    })

    it('refuses sending to yourself', async () => {
      const response = await send(whiskers, { toHandle: '@whiskers', amountMinor: 100 })

      expect(response.status).toBe(422)
      expect(response.body.code).toBe('SELF_TRANSFER_NOT_ALLOWED')
    })

    it('refuses a handle nobody owns', async () => {
      const response = await send(whiskers, { toHandle: '@nobody', amountMinor: 100 })

      expect(response.status).toBe(404)
      expect(response.body.code).toBe('ACCOUNT_NOT_FOUND')
    })

    it('refuses sending to the treasury, which would burn treats', async () => {
      const response = await send(whiskers, { toHandle: '@treasury', amountMinor: 100 })

      expect(response.status).toBe(403)
      expect(response.body.code).toBe('ACCOUNT_NOT_TRANSFERABLE')
    })

    it('refuses a currency the accounts do not hold', async () => {
      const response = await send(whiskers, {
        toHandle: '@mittens',
        amountMinor: 100,
        currency: 'FISH',
      })

      expect(response.status).toBe(422)
      expect(response.body.code).toBe('CURRENCY_MISMATCH')
    })

    it.each([
      ['zero', 0],
      ['a negative amount', -500],
      ['a fraction of a crumb', 12.5],
      ['more than a single transfer may move', 100_000_001],
    ])('refuses %s before it reaches the database', async (_label, amountMinor) => {
      const response = await send(whiskers, { toHandle: '@mittens', amountMinor })

      expect(response.status).toBe(400)
      expect(response.body.code).toBe('VALIDATION_FAILED')
    })

    it('refuses a request with no signed-in cat', async () => {
      const response = await ctx
        .http()
        .post('/v1/transfers')
        .send({ toHandle: '@mittens', amountMinor: 100 })

      expect(response.status).toBe(401)
    })
  })

  describe('twenty cats spending the same treats at once', () => {
    // The test the whole design exists for.
    //
    // Whiskers has 500.00. Twenty transfers of 41.66 arrive at the same
    // instant. Twelve of them fit (499.92); the other eight must be refused.
    //
    // Without a row lock this is the lost update bug: every request reads
    // 500.00, every request decides it can afford 41.66, and twenty transfers
    // of 41.66 leave an account that held 500.00.
    const AMOUNT = 4_166
    const ATTEMPTS = 20
    const AFFORDABLE = 12

    let statuses: number[]

    beforeAll(async () => {
      await ctx.reseed()
      ids()

      const results = await Promise.all(
        Array.from({ length: ATTEMPTS }, (_, i) =>
          send(whiskers, { toHandle: '@luna', amountMinor: AMOUNT, note: `race ${i}` }),
        ),
      )

      statuses = results.map((response) => response.status)
    }, 60_000)

    it('lets exactly twelve through', () => {
      expect(statuses.filter((status) => status === 201)).toHaveLength(AFFORDABLE)
    })

    it('refuses the other eight for insufficient funds', () => {
      expect(statuses.filter((status) => status === 409)).toHaveLength(ATTEMPTS - AFFORDABLE)
    })

    it('never lets the balance go below zero', async () => {
      const remaining = await balanceOf(whiskers)

      expect(remaining).toBe(50_000 - AFFORDABLE * AMOUNT)
      expect(remaining).toBeGreaterThanOrEqual(0)
    })

    it('moves every crumb it took away to the other cat', async () => {
      expect(await balanceOf(luna)).toBe(AFFORDABLE * AMOUNT)
    })

    it('writes exactly two ledger entries per successful transfer', async () => {
      const rows = (await ctx.dataSource.query(`
        SELECT count(*)::int AS bad
        FROM transfers t
        WHERE t.note LIKE 'race %'
          AND (SELECT count(*) FROM ledger_entries WHERE transfer_id = t.id) <> 2
      `)) as Array<{ bad: number }>

      expect(rows[0]!.bad).toBe(0)
    })

    it('leaves every balance matching its ledger', async () => {
      expect(await findReconciliationMismatches(ctx.dataSource)).toEqual([])
    })

    it('creates no treats and destroys none', async () => {
      expect(await ledgerImbalance(ctx.dataSource)).toBe(0)
    })
  })

  describe('transfers running in both directions at once', () => {
    // The deadlock case. Without `ORDER BY a.id` in the locking query:
    //
    //     whiskers -> mittens   locks whiskers, waits for mittens
    //     mittens -> whiskers   locks mittens,  waits for whiskers
    //
    // Both wait forever and Postgres kills one with 40P01. Two psql sessions
    // doing this in request order produce "ERROR: deadlock detected" every
    // time. With the ordering, no cycle can form.
    let statuses: number[]
    let codes: string[]

    beforeAll(async () => {
      await ctx.reseed()
      ids()

      const results = await Promise.all(
        Array.from({ length: 60 }, (_, i) =>
          i % 2 === 0
            ? send(whiskers, { toHandle: '@mittens', amountMinor: 10, note: `cross ${i}` })
            : send(mittens, { toHandle: '@whiskers', amountMinor: 10, note: `cross ${i}` }),
        ),
      )

      statuses = results.map((r) => r.status)
      codes = results.map((r) => (r.body as { code?: string }).code ?? '')
    }, 60_000)

    it('completes all of them', () => {
      expect(statuses.every((status) => status === 201)).toBe(true)
    })

    it('deadlocks zero times', () => {
      expect(codes.filter((code) => code === 'TRANSFER_CONFLICT')).toHaveLength(0)
    })

    it('times out waiting for a lock zero times', () => {
      expect(codes.filter((code) => code === 'LOCK_TIMEOUT')).toHaveLength(0)
    })

    it('leaves the books balanced', async () => {
      expect(await findReconciliationMismatches(ctx.dataSource)).toEqual([])
      expect(await ledgerImbalance(ctx.dataSource)).toBe(0)
    })
  })
})

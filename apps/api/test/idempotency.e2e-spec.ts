import type { TransferResponse } from '@meowpay/shared'

import {
  createTestApp,
  findReconciliationMismatches,
  ledgerImbalance,
  type TestContext,
} from './support/test-app'

/**
 * Idempotency.
 *
 * The scenario the whole feature exists for: a cat taps Send, the money moves,
 * the reply is lost, and the cat taps Send again. That must not be two
 * transfers.
 */
describe('idempotency on POST /v1/transfers', () => {
  let ctx: TestContext
  let whiskers: string
  let mittens: string

  const ids = () => {
    whiskers = ctx.seeded.catIdsByHandle['@whiskers']!
    mittens = ctx.seeded.catIdsByHandle['@mittens']!
  }

  beforeAll(async () => {
    ctx = await createTestApp()
    ids()
  }, 30_000)

  afterAll(async () => {
    await ctx.close()
  })

  /**
   * Each group reseeds once, in its own `beforeAll`.
   *
   * This started life as a single top-level `beforeEach`, which was wrong in a
   * way worth remembering: jest runs a nested `beforeAll` BEFORE the outer
   * `beforeEach`. So the burst of concurrent requests set up below was created,
   * and then wiped, before its own assertions ran.
   */
  const reseed = async () => {
    await ctx.reseed()
    ids()
  }

  const send = (catId: string, key: string | null, body: Record<string, unknown>) => {
    const request = ctx.http().post('/v1/transfers').set('X-Cat-Id', catId)
    return key === null ? request.send(body) : request.set('Idempotency-Key', key).send(body)
  }

  const balanceOf = async (catId: string): Promise<number> => {
    const response = await ctx.http().get('/v1/me/account').set('X-Cat-Id', catId).expect(200)
    return response.body.balanceMinor as number
  }

  const countTransfers = async (): Promise<number> => {
    const rows = (await ctx.dataSource.query(`SELECT count(*)::int AS n FROM transfers`)) as Array<{
      n: number
    }>
    return rows[0]!.n
  }

  describe('the key is required', () => {
    beforeAll(reseed)

    it('refuses a request with no Idempotency-Key', async () => {
      // Optional would mean the safe path is the one a client has to remember
      // to opt into. That is backwards for an endpoint that moves money.
      const response = await send(whiskers, null, { toHandle: '@mittens', amountMinor: 100 })

      expect(response.status).toBe(400)
      expect(response.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED')
    })

    // A key containing a newline is not in this list: Node's HTTP client
    // refuses to put one in a header at all, so it can never reach us. The
    // charset rule still exists for callers that are not Node.
    it.each([
      ['too short', 'abc'],
      ['a space', 'has a space here'],
      ['a slash, which could look like a path', 'abcdefgh/../../etc'],
      ['a percent escape', 'abcdefgh%0Afake'],
      ['angle brackets', 'abcdefgh<script>'],
      ['too long', 'x'.repeat(256)],
    ])('refuses a key with %s', async (_why, key) => {
      const response = await send(whiskers, key, { toHandle: '@mittens', amountMinor: 100 })

      expect(response.status).toBe(400)
      expect(response.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED')
    })

    it('accepts a UUID, which is what most clients will send', async () => {
      const response = await send(whiskers, '3f2b9c14-7d8e-4a51-9b02-6c1de4f78a93', {
        toHandle: '@mittens',
        amountMinor: 100,
      })

      expect(response.status).toBe(201)
    })
  })

  describe('the same request twice', () => {
    beforeAll(reseed)

    it('moves the money once and returns the same transfer both times', async () => {
      const first = await send(whiskers, 'lost-reply-0001', {
        toHandle: '@mittens',
        amountMinor: 500,
      })
      const second = await send(whiskers, 'lost-reply-0001', {
        toHandle: '@mittens',
        amountMinor: 500,
      })

      expect(first.status).toBe(201)
      expect(second.status).toBe(201)
      expect((second.body as TransferResponse).id).toBe((first.body as TransferResponse).id)

      // The whole point: 500 left the account once, not twice.
      expect(await balanceOf(whiskers)).toBe(50_000 - 500)
      expect(await balanceOf(mittens)).toBe(25_000 + 500)
    })

    it('marks the second answer as a replay', async () => {
      await send(whiskers, 'replay-header-0002', { toHandle: '@mittens', amountMinor: 100 })
      const second = await send(whiskers, 'replay-header-0002', {
        toHandle: '@mittens',
        amountMinor: 100,
      })

      expect(second.headers['idempotent-replay']).toBe('true')
    })

    it('does not mark the first answer as a replay', async () => {
      const first = await send(whiskers, 'replay-header-0003', {
        toHandle: '@mittens',
        amountMinor: 100,
      })

      expect(first.headers['idempotent-replay']).toBeUndefined()
    })

    it('returns byte-for-byte the same body', async () => {
      const first = await send(whiskers, 'same-body-0004', {
        toHandle: '@mittens',
        amountMinor: 42,
      })
      const second = await send(whiskers, 'same-body-0004', {
        toHandle: '@mittens',
        amountMinor: 42,
      })

      expect(second.body).toEqual(first.body)
    })

    it('writes only one transfer row', async () => {
      const before = await countTransfers()

      await send(whiskers, 'one-row-0005', { toHandle: '@mittens', amountMinor: 60 })
      await send(whiskers, 'one-row-0005', { toHandle: '@mittens', amountMinor: 60 })
      await send(whiskers, 'one-row-0005', { toHandle: '@mittens', amountMinor: 60 })

      expect(await countTransfers()).toBe(before + 1)
    })

    it('still replays when the same request is typed differently', async () => {
      // These two bodies mean exactly the same thing: the keys are in a
      // different order, and `currency` is spelled out rather than defaulted.
      // Hashing raw bytes would call them different requests and refuse the
      // retry, which helps nobody.
      const first = await send(whiskers, 'canonical-0006', {
        toHandle: '@mittens',
        amountMinor: 250,
      })
      const second = await send(whiskers, 'canonical-0006', {
        amountMinor: 250,
        currency: 'TREAT',
        toHandle: '@mittens',
      })

      expect(second.status).toBe(201)
      expect(second.headers['idempotent-replay']).toBe('true')
      expect((second.body as TransferResponse).id).toBe((first.body as TransferResponse).id)
    })
  })

  describe('the same key for a different request', () => {
    beforeAll(reseed)

    it('refuses with 409 rather than guessing', async () => {
      // A client bug. Returning the first transfer's receipt would tell them a
      // payment succeeded that never happened; doing the new transfer would
      // defeat the whole point of the key.
      await send(whiskers, 'reused-0007', { toHandle: '@mittens', amountMinor: 100 }).expect(201)

      const response = await send(whiskers, 'reused-0007', {
        toHandle: '@mittens',
        amountMinor: 999,
      })

      expect(response.status).toBe(409)
      expect(response.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT')
    })

    it('notices a different payee, not just a different amount', async () => {
      await send(whiskers, 'reused-0008', { toHandle: '@mittens', amountMinor: 100 }).expect(201)

      const response = await send(whiskers, 'reused-0008', {
        toHandle: '@luna',
        amountMinor: 100,
      })

      expect(response.status).toBe(409)
      expect(response.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT')
    })

    it('moves no money when it refuses a conflict', async () => {
      await send(whiskers, 'reused-0009', { toHandle: '@mittens', amountMinor: 100 }).expect(201)
      const after = await balanceOf(whiskers)

      await send(whiskers, 'reused-0009', { toHandle: '@mittens', amountMinor: 5_000 }).expect(409)

      expect(await balanceOf(whiskers)).toBe(after)
    })
  })

  describe('keys belong to one cat', () => {
    beforeAll(reseed)

    it('lets two cats use the same key for their own payments', async () => {
      // Keys are scoped per cat: PRIMARY KEY (cat_id, key). Otherwise one
      // customer picking "1" could collide with another customer's "1", and
      // one of them would get somebody else's receipt.
      const first = await send(whiskers, 'shared-key-0010', {
        toHandle: '@luna',
        amountMinor: 100,
      })
      const second = await send(mittens, 'shared-key-0010', {
        toHandle: '@luna',
        amountMinor: 100,
      })

      expect(first.status).toBe(201)
      expect(second.status).toBe(201)
      expect((second.body as TransferResponse).id).not.toBe((first.body as TransferResponse).id)
      expect(second.headers['idempotent-replay']).toBeUndefined()
    })
  })

  describe('a refusal is remembered too', () => {
    beforeAll(reseed)

    it('gives the same refusal on a retry', async () => {
      const first = await send(whiskers, 'refused-0011', {
        toHandle: '@mittens',
        amountMinor: 90_000,
      })
      const second = await send(whiskers, 'refused-0011', {
        toHandle: '@mittens',
        amountMinor: 90_000,
      })

      expect(first.status).toBe(409)
      expect(first.body.code).toBe('INSUFFICIENT_FUNDS')
      expect(second.status).toBe(409)
      expect(second.body.code).toBe('INSUFFICIENT_FUNDS')
    })

    it('STILL refuses after the money arrives', async () => {
      // The test that makes "same key, same answer" mean something.
      //
      // Whiskers cannot afford it, so it is refused. Then money arrives. A
      // retry of the *same key* must still be refused - because it is a retry
      // of an attempt that already has an answer, not a new attempt.
      //
      // Without the stored refusal, the retry would quietly succeed, and a cat
      // who saw "not enough treats" and gave up would find the money gone
      // later.
      await send(whiskers, 'refused-0012', {
        toHandle: '@mittens',
        amountMinor: 90_000,
      }).expect(409)

      await send(mittens, 'topup-0012', { toHandle: '@whiskers', amountMinor: 25_000 }).expect(201)
      expect(await balanceOf(whiskers)).toBe(75_000)

      const retry = await send(whiskers, 'refused-0012', {
        toHandle: '@mittens',
        amountMinor: 90_000,
      })

      expect(retry.status).toBe(409)
      expect(retry.body.code).toBe('INSUFFICIENT_FUNDS')
      expect(await balanceOf(whiskers)).toBe(75_000)
    })

    it('gives a replayed refusal the current request id, not the original one', async () => {
      // A replayed error goes back through the normal exception filter, so it
      // is identical in shape to a fresh one - and carries the id of the
      // request reading it now, which is the one support will search for.
      const first = await send(whiskers, 'refused-0013', {
        toHandle: '@mittens',
        amountMinor: 90_000,
      })
      const second = await send(whiskers, 'refused-0013', {
        toHandle: '@mittens',
        amountMinor: 90_000,
      })

      expect(second.body.requestId).toEqual(expect.any(String))
      expect(second.body.requestId).not.toBe(first.body.requestId)
      expect(second.body.requestId).toBe(second.headers['x-request-id'])
    })
  })

  describe('the same key arriving many times at once', () => {
    // The double-tap, at machine speed. Ten copies of one request, all in
    // flight together, all past the "have I seen this?" check before any of
    // them commits.
    let statuses: number[]
    let transferIds: string[]
    let replays: number

    let balancesAfter: { whiskers: number; mittens: number }
    let rowsAfter: { transfers: number; legs: number }
    let mismatches: unknown[]
    let imbalance: number

    beforeAll(async () => {
      await reseed()

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          send(whiskers, 'the-one-and-only-0014', { toHandle: '@mittens', amountMinor: 777 }),
        ),
      )

      statuses = results.map((r) => r.status)
      transferIds = results.map((r) => (r.body as TransferResponse).id)
      replays = results.filter((r) => r.headers['idempotent-replay'] === 'true').length

      // Read the state HERE, while it is still the state this burst produced.
      balancesAfter = { whiskers: await balanceOf(whiskers), mittens: await balanceOf(mittens) }
      rowsAfter = (
        (await ctx.dataSource.query(`
          SELECT count(*)::int AS transfers,
                 (SELECT count(*)::int FROM ledger_entries l
                  JOIN transfers t2 ON t2.id = l.transfer_id
                  WHERE t2.amount_minor = 777) AS legs
          FROM transfers WHERE amount_minor = 777
        `)) as Array<{ transfers: number; legs: number }>
      )[0]!
      mismatches = await findReconciliationMismatches(ctx.dataSource)
      imbalance = await ledgerImbalance(ctx.dataSource)
    }, 60_000)

    it('answers every one of them successfully', () => {
      expect(statuses).toEqual(Array(10).fill(201))
    })

    it('gives them all the same transfer', () => {
      expect(new Set(transferIds).size).toBe(1)
    })

    it('does the work exactly once and replays the rest', () => {
      expect(replays).toBe(9)
    })

    it('moves the money exactly once', () => {
      expect(balancesAfter.whiskers).toBe(50_000 - 777)
      expect(balancesAfter.mittens).toBe(25_000 + 777)
    })

    it('writes one transfer and two ledger entries, no more', () => {
      expect(rowsAfter).toEqual({ transfers: 1, legs: 2 })
    })

    it('leaves the books balanced', () => {
      expect(mismatches).toEqual([])
      expect(imbalance).toBe(0)
    })
  })
})

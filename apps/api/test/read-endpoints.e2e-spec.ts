import type { TransactionResponse } from '@meowpay/shared'

import { createTestApp, findReconciliationMismatches, type TestContext } from './support/test-app'

/**
 * The read endpoints, against the real database with the real seed data.
 *
 * Needs Postgres running: `pnpm db:up && pnpm db:migrate`.
 */
describe('read endpoints', () => {
  let ctx: TestContext
  let whiskers: string
  let mittens: string
  let luna: string

  beforeAll(async () => {
    ctx = await createTestApp()
    whiskers = ctx.seeded.catIdsByHandle['@whiskers']!
    mittens = ctx.seeded.catIdsByHandle['@mittens']!
    luna = ctx.seeded.catIdsByHandle['@luna']!
  }, 30_000)

  afterAll(async () => {
    await ctx.close()
  })

  describe('GET /v1/cats', () => {
    it('lists the cats you can send treats to', async () => {
      const response = await ctx.http().get('/v1/cats').set('X-Cat-Id', whiskers).expect(200)

      expect(response.body.cats.map((c: { handle: string }) => c.handle)).toEqual([
        '@luna',
        '@mittens',
        '@shadow',
        '@whiskers',
      ])
    })

    it('never offers the treasury', async () => {
      // @treasury holds the ISSUER account - the one allowed to go negative,
      // because it is where treats come from. Offering it in a "send to"
      // picker invites somebody to try to mint money.
      const response = await ctx.http().get('/v1/cats').set('X-Cat-Id', whiskers).expect(200)

      const handles = response.body.cats.map((c: { handle: string }) => c.handle)
      expect(handles).not.toContain('@treasury')
    })

    it('needs a signed-in cat', async () => {
      const response = await ctx.http().get('/v1/cats').expect(401)

      expect(response.body.code).toBe('UNAUTHENTICATED')
    })
  })

  describe('GET /v1/me/account', () => {
    it('returns the balance in whole crumbs, not a decimal', async () => {
      const response = await ctx.http().get('/v1/me/account').set('X-Cat-Id', whiskers).expect(200)

      expect(response.body.balanceMinor).toBe(50_000)
      expect(Number.isInteger(response.body.balanceMinor)).toBe(true)
      expect(response.body.currency).toBe('TREAT')
      expect(response.body.cat.handle).toBe('@whiskers')
    })

    it('returns a zero balance as 0, not as null or missing', async () => {
      const response = await ctx.http().get('/v1/me/account').set('X-Cat-Id', luna).expect(200)

      expect(response.body.balanceMinor).toBe(0)
    })

    it('gives each cat their own balance and nobody else the option to ask', async () => {
      // There is no accountId parameter to tamper with. The account comes from
      // the signed-in cat, so there is no version of this endpoint where
      // changing a number in the URL reads someone else's balance.
      const mine = await ctx.http().get('/v1/me/account').set('X-Cat-Id', whiskers).expect(200)
      const theirs = await ctx.http().get('/v1/me/account').set('X-Cat-Id', mittens).expect(200)

      expect(mine.body.balanceMinor).toBe(50_000)
      expect(theirs.body.balanceMinor).toBe(25_000)
      expect(mine.body.id).not.toBe(theirs.body.id)
    })
  })

  describe('GET /v1/me/transactions', () => {
    it('shows the opening balance, with the treasury as the other side', async () => {
      const response = await ctx
        .http()
        .get('/v1/me/transactions')
        .set('X-Cat-Id', whiskers)
        .expect(200)

      expect(response.body.transactions).toHaveLength(1)

      const entry = response.body.transactions[0] as TransactionResponse
      expect(entry.direction).toBe('CREDIT')
      expect(entry.amountMinor).toBe(50_000)
      expect(entry.balanceAfterMinor).toBe(50_000)
      expect(entry.counterparty.handle).toBe('@treasury')
      expect(entry.note).toBe('Opening balance')
    })

    it('is empty for a cat who has never moved money', async () => {
      const response = await ctx.http().get('/v1/me/transactions').set('X-Cat-Id', luna).expect(200)

      expect(response.body).toEqual({ transactions: [], nextCursor: null })
    })

    it('says there is no next page when there is not', async () => {
      const response = await ctx
        .http()
        .get('/v1/me/transactions')
        .set('X-Cat-Id', whiskers)
        .expect(200)

      expect(response.body.nextCursor).toBeNull()
    })

    it('refuses a limit above the cap, rather than trying to serve it', async () => {
      // Without a cap, ?limit=1000000 is a one-line way to make the server
      // build a huge response, and it costs the caller nothing to send.
      const response = await ctx
        .http()
        .get('/v1/me/transactions?limit=1000000')
        .set('X-Cat-Id', whiskers)
        .expect(400)

      expect(response.body.code).toBe('VALIDATION_FAILED')
      expect(response.body.details[0].field).toBe('limit')
    })

    it.each(['0', '-1', 'abc'])('refuses limit=%s', async (limit) => {
      await ctx
        .http()
        .get(`/v1/me/transactions?limit=${limit}`)
        .set('X-Cat-Id', whiskers)
        .expect(400)
    })

    it('refuses a cursor that is not a row id', async () => {
      await ctx
        .http()
        .get('/v1/me/transactions?cursor=not-a-uuid')
        .set('X-Cat-Id', whiskers)
        .expect(400)
    })
  })

  describe('GET /v1/me/transactions with real history', () => {
    let transferIds: string[]

    beforeAll(async () => {
      // 25 real transfers, written the same way the service will write them:
      // one transfer row, two ledger entries, both balances updated.
      transferIds = []
      const source = ctx.seeded.accountsByHandle['@whiskers']!
      const destination = ctx.seeded.accountsByHandle['@mittens']!

      for (let i = 1; i <= 25; i++) {
        await ctx.dataSource.transaction(async (manager) => {
          const [transfer] = (await manager.query(
            `INSERT INTO transfers (source_account_id, destination_account_id, amount_minor,
                                    currency, status, note)
             VALUES ($1, $2, $3, 'TREAT', 'COMPLETED', $4) RETURNING id`,
            [source, destination, 100 * i, `payment ${i}`],
          )) as Array<{ id: string }>

          const [[src]] = (await manager.query(
            `UPDATE accounts SET balance_minor = balance_minor - $1 WHERE id = $2
             RETURNING balance_minor`,
            [100 * i, source],
          )) as [Array<{ balance_minor: string }>, number]

          const [[dst]] = (await manager.query(
            `UPDATE accounts SET balance_minor = balance_minor + $1 WHERE id = $2
             RETURNING balance_minor`,
            [100 * i, destination],
          )) as [Array<{ balance_minor: string }>, number]

          await manager.query(
            `INSERT INTO ledger_entries (transfer_id, account_id, direction, amount_minor, balance_after)
             VALUES ($1, $2, 'DEBIT', $3, $4), ($1, $5, 'CREDIT', $3, $6)`,
            [transfer!.id, source, 100 * i, src!.balance_minor, destination, dst!.balance_minor],
          )

          transferIds.push(transfer!.id)
        })
      }
    }, 30_000)

    it('returns the newest movement first', async () => {
      const response = await ctx
        .http()
        .get('/v1/me/transactions?limit=5')
        .set('X-Cat-Id', whiskers)
        .expect(200)

      const notes = response.body.transactions.map((t: TransactionResponse) => t.note)
      expect(notes).toEqual(['payment 25', 'payment 24', 'payment 23', 'payment 22', 'payment 21'])
    })

    it('walks every page with no duplicates and nothing skipped', async () => {
      const seen: string[] = []
      let cursor: string | null = null
      let pages = 0

      do {
        const url: string = '/v1/me/transactions?limit=10' + (cursor ? `&cursor=${cursor}` : '')
        const response = await ctx.http().get(url).set('X-Cat-Id', whiskers).expect(200)

        seen.push(...response.body.transactions.map((t: TransactionResponse) => t.id))
        cursor = response.body.nextCursor as string | null
        pages++
      } while (cursor && pages < 20)

      // 25 transfers plus the opening balance.
      expect(seen).toHaveLength(26)
      expect(new Set(seen).size).toBe(26)

      // UUID v7 climbs with time, so newest-first is also id-descending.
      for (let i = 0; i < seen.length - 1; i++) {
        expect(seen[i]! > seen[i + 1]!).toBe(true)
      }
    })

    it('does not repeat a row when new transfers arrive mid-paging', async () => {
      // The reason the cursor is an id and not an OFFSET. With OFFSET, rows
      // inserted above the window shift everything down, so the customer sees
      // some transactions twice and never sees others at all.
      const first = await ctx
        .http()
        .get('/v1/me/transactions?limit=5')
        .set('X-Cat-Id', whiskers)
        .expect(200)

      const source = ctx.seeded.accountsByHandle['@whiskers']!
      const destination = ctx.seeded.accountsByHandle['@shadow']!

      for (let i = 0; i < 3; i++) {
        await ctx.dataSource.transaction(async (manager) => {
          const [transfer] = (await manager.query(
            `INSERT INTO transfers (source_account_id, destination_account_id, amount_minor,
                                    currency, status, note)
             VALUES ($1, $2, 50, 'TREAT', 'COMPLETED', 'arrived mid-paging') RETURNING id`,
            [source, destination],
          )) as Array<{ id: string }>

          const [[src]] = (await manager.query(
            `UPDATE accounts SET balance_minor = balance_minor - 50 WHERE id = $1
             RETURNING balance_minor`,
            [source],
          )) as [Array<{ balance_minor: string }>, number]

          const [[dst]] = (await manager.query(
            `UPDATE accounts SET balance_minor = balance_minor + 50 WHERE id = $1
             RETURNING balance_minor`,
            [destination],
          )) as [Array<{ balance_minor: string }>, number]

          await manager.query(
            `INSERT INTO ledger_entries (transfer_id, account_id, direction, amount_minor, balance_after)
             VALUES ($1, $2, 'DEBIT', 50, $3), ($1, $4, 'CREDIT', 50, $5)`,
            [transfer!.id, source, src!.balance_minor, destination, dst!.balance_minor],
          )
        })
      }

      const second = await ctx
        .http()
        .get(`/v1/me/transactions?limit=5&cursor=${first.body.nextCursor}`)
        .set('X-Cat-Id', whiskers)
        .expect(200)

      const firstIds = new Set(first.body.transactions.map((t: TransactionResponse) => t.id))
      const secondIds = second.body.transactions.map((t: TransactionResponse) => t.id)

      expect(secondIds.filter((id: string) => firstIds.has(id))).toEqual([])
    })

    it('leaves the books balanced after all that writing', async () => {
      expect(await findReconciliationMismatches(ctx.dataSource)).toEqual([])
    })
  })

  describe('GET /v1/transfers/:id', () => {
    let transferId: string

    beforeAll(async () => {
      // Pick a transfer that whiskers and mittens BOTH took part in.
      //
      // The first version of this grabbed whiskers' newest transaction, which
      // quietly broke: an earlier test in this file writes whiskers -> shadow
      // transfers, so "newest" stopped being one mittens was party to. A test
      // that depends on what a previous test happened to leave behind is a
      // test that fails for the wrong reason later.
      const response = await ctx
        .http()
        .get('/v1/me/transactions?limit=100')
        .set('X-Cat-Id', whiskers)
        .expect(200)

      const withMittens = (response.body.transactions as TransactionResponse[]).find(
        (entry) => entry.counterparty.handle === '@mittens',
      )

      expect(withMittens).toBeDefined()
      transferId = withMittens!.transferId
    })

    it('shows both sides of the double entry', async () => {
      const response = await ctx
        .http()
        .get(`/v1/transfers/${transferId}`)
        .set('X-Cat-Id', whiskers)
        .expect(200)

      expect(response.body.legs).toHaveLength(2)
      expect(response.body.legs.map((l: { direction: string }) => l.direction)).toEqual([
        'DEBIT',
        'CREDIT',
      ])

      // The two legs move the same amount in opposite directions. That is the
      // whole idea, visible on a receipt.
      const [debit, credit] = response.body.legs
      expect(debit.amountMinor).toBe(credit.amountMinor)
      expect(debit.accountId).not.toBe(credit.accountId)
      expect(debit.amountMinor).toBe(response.body.amountMinor)
    })

    it('lets the other party read it too', async () => {
      await ctx.http().get(`/v1/transfers/${transferId}`).set('X-Cat-Id', mittens).expect(200)
    })

    it('answers 404 - not 403 - to a cat who was not involved', async () => {
      // A 403 would confirm the transfer exists, which is exactly what someone
      // guessing ids wants to learn. It also leaks that two particular cats
      // did business, which is private in itself.
      const response = await ctx
        .http()
        .get(`/v1/transfers/${transferId}`)
        .set('X-Cat-Id', luna)
        .expect(404)

      expect(response.body.code).toBe('TRANSFER_NOT_FOUND')
    })

    it('answers a transfer that does not exist exactly the same way', async () => {
      const response = await ctx
        .http()
        .get('/v1/transfers/01a02127-8fdb-7c81-bfe7-000000000000')
        .set('X-Cat-Id', luna)
        .expect(404)

      expect(response.body.code).toBe('TRANSFER_NOT_FOUND')
    })

    it('refuses a malformed id without asking the database', async () => {
      // A malformed uuid reaching Postgres raises a type error, which would
      // surface as a 500 - our fault, for their bad input.
      const response = await ctx
        .http()
        .get('/v1/transfers/not-a-uuid')
        .set('X-Cat-Id', whiskers)
        .expect(400)

      expect(response.body.code).toBe('VALIDATION_FAILED')
    })
  })
})

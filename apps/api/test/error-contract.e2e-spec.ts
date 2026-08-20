import { Controller, Get, Post, Body, INestApplication, UseGuards, UsePipes } from '@nestjs/common'
import { APP_FILTER } from '@nestjs/core'
import { ConfigModule } from '@nestjs/config'
import { getRepositoryToken } from '@nestjs/typeorm'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { z } from 'zod'

import { CatAuthGuard } from '../src/auth/cat-auth.guard'
import { CurrentCat } from '../src/auth/current-cat.decorator'
import { Cat } from '../src/cats/cat.entity'
import { AllExceptionsFilter } from '../src/common/errors/all-exceptions.filter'
import { AppError } from '../src/common/errors/app-error'
import { LoggingModule } from '../src/common/logging/logger.module'
import { ZodValidationPipe } from '../src/common/validation/zod-validation.pipe'

/**
 * Proves the error contract end to end, over real HTTP.
 *
 * The controller below exists only inside this file. Phase 4 builds the layer
 * that every later endpoint sits on - the error shape, the request id, the
 * guard, the validation pipe - and that layer has to be provable before there
 * is anything real to hang off it.
 *
 * The Cat repository is faked. What is under test is the guard's decisions,
 * not TypeORM's ability to read a row.
 */

const KNOWN_CAT: Cat = {
  id: '01a02127-8fdb-7c81-bfe7-ab17daad9b11',
  handle: '@whiskers',
  displayName: 'Whiskers',
  createdAt: new Date('2026-08-21T00:00:00Z'),
}

const sendSchema = z.object({
  toHandle: z.string().min(2),
  amountMinor: z.number().int().positive(),
})

@Controller('demo')
class DemoController {
  @Get('fine')
  fine(): { ok: true } {
    return { ok: true }
  }

  @Get('refused')
  refused(): never {
    throw new AppError('INSUFFICIENT_FUNDS', 'Not enough treats.')
  }

  @Get('boom')
  boom(): never {
    // The kind of bug nobody planned for.
    throw new TypeError('cannot read property balanceMinor of undefined at line 42 of secret.ts')
  }

  @Get('deadlock')
  deadlock(): never {
    throw Object.assign(new Error('deadlock detected'), { code: '40P01' })
  }

  @Get('lock-timeout')
  lockTimeout(): never {
    throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' })
  }

  @Get('overdraft-slipped-through')
  overdraft(): never {
    // A CHECK constraint firing means OUR bug, not the caller's.
    throw Object.assign(new Error('new row violates check constraint'), {
      code: '23514',
      constraint: 'ck_accounts_balance_not_negative',
      table: 'accounts',
    })
  }

  @Post('send')
  @UsePipes(new ZodValidationPipe(sendSchema))
  send(@Body() body: z.infer<typeof sendSchema>): { received: number } {
    return { received: body.amountMinor }
  }

  @Get('who-am-i')
  @UseGuards(CatAuthGuard)
  whoAmI(@CurrentCat() cat: Cat): { handle: string } {
    return { handle: cat.handle }
  }
}

describe('the error contract', () => {
  let app: INestApplication
  let http: () => request.Agent

  beforeAll(async () => {
    process.env.LOG_LEVEL = 'silent'
    process.env.LOG_FORMAT = 'json'

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ LOG_LEVEL: 'silent', LOG_FORMAT: 'json' })],
        }),
        LoggingModule,
      ],
      controllers: [DemoController],
      providers: [
        CatAuthGuard,
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        {
          provide: getRepositoryToken(Cat),
          useValue: {
            findOne: ({ where }: { where: { id: string } }) =>
              Promise.resolve(where.id === KNOWN_CAT.id ? KNOWN_CAT : null),
          },
        },
      ],
    }).compile()

    app = moduleRef.createNestApplication()
    await app.init()
    http = () => request(app.getHttpServer() as Parameters<typeof request>[0])
  })

  afterAll(async () => {
    await app.close()
  })

  describe('the request id', () => {
    it('comes back on a successful response', async () => {
      const response = await http().get('/demo/fine').expect(200)

      expect(response.headers['x-request-id']).toMatch(/^req_[0-9a-f]{16}$/)
    })

    it('keeps an id the caller sent, so one click can be traced end to end', async () => {
      const response = await http()
        .get('/demo/fine')
        .set('X-Request-Id', 'web_01hq2x9v8k3m4n5p')
        .expect(200)

      expect(response.headers['x-request-id']).toBe('web_01hq2x9v8k3m4n5p')
    })

    it('replaces an id containing a newline, which could forge log lines', async () => {
      const response = await http()
        .get('/demo/fine')
        .set('X-Request-Id', 'abcdefgh fake-log-line')
        .expect(200)

      expect(response.headers['x-request-id']).toMatch(/^req_[0-9a-f]{16}$/)
    })

    it('is the SAME id in the error body as in the header', async () => {
      // If these ever differ, the whole feature is decoration: a customer
      // quotes an id that matches nothing in the logs.
      const response = await http().get('/demo/refused').expect(409)

      expect(response.body.requestId).toBe(response.headers['x-request-id'])
    })
  })

  describe('an error we raised on purpose', () => {
    it('uses the status the code maps to, and says exactly what happened', async () => {
      const response = await http().get('/demo/refused').expect(409)

      expect(response.body).toEqual({
        code: 'INSUFFICIENT_FUNDS',
        message: 'Not enough treats.',
        requestId: expect.stringMatching(/^req_[0-9a-f]{16}$/),
      })
    })
  })

  describe('a bug nobody planned for', () => {
    it('is a 500 and says nothing about itself', async () => {
      const response = await http().get('/demo/boom').expect(500)

      expect(response.body).toEqual({
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong on our side.',
        requestId: expect.any(String),
      })
    })

    it('leaks no file name, line number or internal wording', async () => {
      const response = await http().get('/demo/boom').expect(500)
      const text = JSON.stringify(response.body)

      expect(text).not.toContain('secret.ts')
      expect(text).not.toContain('balanceMinor')
      expect(text).not.toContain('line 42')
      expect(text).not.toContain('stack')
    })
  })

  describe('failures that come from Postgres', () => {
    it('turns a deadlock into a retryable 409, not a 500', async () => {
      const response = await http().get('/demo/deadlock').expect(409)

      expect(response.body.code).toBe('TRANSFER_CONFLICT')
    })

    it('turns a lock timeout into a 503 - busy, not broken', async () => {
      const response = await http().get('/demo/lock-timeout').expect(503)

      expect(response.body.code).toBe('LOCK_TIMEOUT')
    })

    it('turns a CHECK violation into a 500, because that one is OUR bug', async () => {
      // ck_accounts_balance_not_negative firing means the service let through
      // a transfer it should have refused. Answering 400 would blame the
      // caller for a bug on our side and hide it from our own alerts.
      const response = await http().get('/demo/overdraft-slipped-through').expect(500)

      expect(response.body.code).toBe('INTERNAL_ERROR')
    })

    it('never leaks a constraint or table name to the caller', async () => {
      const response = await http().get('/demo/overdraft-slipped-through').expect(500)
      const text = JSON.stringify(response.body)

      // Those names go to the logs, where we can read them and a stranger cannot.
      // A leaked SQL error hands an attacker your schema for free.
      expect(text).not.toContain('ck_accounts_balance_not_negative')
      expect(text).not.toContain('accounts')
      expect(text).not.toContain('check constraint')
    })
  })

  describe('an unknown route', () => {
    it('is a 404 in our shape, not Nest own', async () => {
      const response = await http().get('/nope').expect(404)

      expect(response.body).toEqual({
        code: 'ROUTE_NOT_FOUND',
        message: 'No such endpoint.',
        requestId: expect.any(String),
      })
    })
  })

  describe('validation', () => {
    it('accepts a good body and hands the controller typed data', async () => {
      const response = await http()
        .post('/demo/send')
        .send({ toHandle: '@mittens', amountMinor: 5000 })
        .expect(201)

      expect(response.body).toEqual({ received: 5000 })
    })

    it('names the field that is wrong, so a form can point at it', async () => {
      const response = await http()
        .post('/demo/send')
        .send({ toHandle: '@mittens', amountMinor: -1 })
        .expect(400)

      expect(response.body.code).toBe('VALIDATION_FAILED')
      expect(response.body.details).toEqual([{ field: 'amountMinor', message: expect.any(String) }])
    })

    it('reports every problem at once, not one per round trip', async () => {
      const response = await http().post('/demo/send').send({}).expect(400)

      expect(response.body.details).toHaveLength(2)
      expect(response.body.details.map((d: { field: string }) => d.field).sort()).toEqual([
        'amountMinor',
        'toHandle',
      ])
    })

    it('does not echo the value that was sent back to the caller', async () => {
      // Echoing input back turns a validation message into a way to bounce
      // content off the API - and if the value was a token, it is now in the
      // caller's console and in any error reporting tool they use.
      const response = await http()
        .post('/demo/send')
        .send({ toHandle: '@mittens', amountMinor: 'super-secret-token-value' })
        .expect(400)

      expect(JSON.stringify(response.body)).not.toContain('super-secret-token-value')
    })

    it('strips keys the schema does not know about', async () => {
      const response = await http()
        .post('/demo/send')
        .send({ toHandle: '@mittens', amountMinor: 100, isAdmin: true })
        .expect(201)

      expect(response.body).toEqual({ received: 100 })
    })
  })

  describe('the guard', () => {
    it('lets a known cat through and hands the controller the cat', async () => {
      const response = await http().get('/demo/who-am-i').set('X-Cat-Id', KNOWN_CAT.id).expect(200)

      expect(response.body).toEqual({ handle: '@whiskers' })
    })

    it('refuses a request with no header at all', async () => {
      const response = await http().get('/demo/who-am-i').expect(401)

      expect(response.body.code).toBe('UNAUTHENTICATED')
    })

    it('refuses a malformed id without asking the database', async () => {
      // A malformed uuid reaching Postgres would raise a type error, which
      // would surface as a 500 - our fault, for their bad input.
      const response = await http().get('/demo/who-am-i').set('X-Cat-Id', 'not-a-uuid').expect(401)

      expect(response.body.code).toBe('UNAUTHENTICATED')
    })

    it('answers an unknown cat exactly like a malformed one', async () => {
      // Same status AND same wording, on purpose. A 404 "no such cat" here
      // would turn the endpoint into a lookup service: send a UUID, learn
      // whether that customer exists.
      const unknown = await http()
        .get('/demo/who-am-i')
        .set('X-Cat-Id', '01a02127-8fdb-7c81-bfe7-000000000000')
        .expect(401)

      const malformed = await http().get('/demo/who-am-i').set('X-Cat-Id', 'not-a-uuid').expect(401)

      expect(unknown.body.code).toBe(malformed.body.code)
      expect(unknown.body.message).toBe(malformed.body.message)
    })
  })
})

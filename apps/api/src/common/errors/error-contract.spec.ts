import { API_ERROR_CODES, type ApiErrorCode, httpStatusForErrorCode } from '@meowpay/shared'

import { TRANSFER_REFUSAL_CODES } from '../../transfers/transfer-rules'
import { AppError } from './app-error'
import { isRetryableConflict, postgresErrorToAppError } from './postgres-error'

describe('every transfer refusal is part of the error contract', () => {
  // Without this, someone adds a refusal code to the rules, forgets the
  // contract, and the API answers a real refusal with a 500. The two lists
  // have to be provably in step.
  it.each(TRANSFER_REFUSAL_CODES)('%s has an HTTP status', (code) => {
    expect(Object.keys(API_ERROR_CODES)).toContain(code)
    expect(httpStatusForErrorCode(code as ApiErrorCode)).toBeGreaterThanOrEqual(400)
  })

  it('never answers a refusal with a 500 - a refusal is not a failure', () => {
    for (const code of TRANSFER_REFUSAL_CODES) {
      expect(httpStatusForErrorCode(code as ApiErrorCode)).toBeLessThan(500)
    }
  })
})

describe('AppError', () => {
  it('takes its status from the code, so one failure cannot have two statuses', () => {
    expect(new AppError('INSUFFICIENT_FUNDS', 'x').status).toBe(409)
    expect(new AppError('UNAUTHENTICATED', 'x').status).toBe(401)
    expect(new AppError('INTERNAL_ERROR', 'x').status).toBe(500)
  })

  it('carries optional details for field-level problems', () => {
    const error = new AppError('VALIDATION_FAILED', 'x', [{ field: 'amountMinor', message: 'y' }])

    expect(error.details).toEqual([{ field: 'amountMinor', message: 'y' }])
  })
})

describe('the status codes we chose', () => {
  it.each([
    // Retrying the SAME request later could succeed. That is what 409 means.
    ['INSUFFICIENT_FUNDS', 409],
    ['TRANSFER_CONFLICT', 409],
    ['IDEMPOTENCY_KEY_CONFLICT', 409],
    // The request is well formed but asks for something that makes no sense.
    ['SELF_TRANSFER_NOT_ALLOWED', 422],
    ['CURRENCY_MISMATCH', 422],
    // Busy, not broken.
    ['LOCK_TIMEOUT', 503],
    // Who are you.
    ['UNAUTHENTICATED', 401],
    // You are known, and still may not.
    ['ACCOUNT_NOT_TRANSFERABLE', 403],
  ] as const)('%s is %d', (code, status) => {
    expect(httpStatusForErrorCode(code)).toBe(status)
  })
})

describe('mapping Postgres failures', () => {
  const pg = (code: string) => Object.assign(new Error('pg'), { code })

  it('treats a deadlock as something worth retrying', () => {
    expect(postgresErrorToAppError(pg('40P01'))?.code).toBe('TRANSFER_CONFLICT')
    expect(isRetryableConflict(pg('40P01'))).toBe(true)
  })

  it('treats a serialization failure the same way', () => {
    expect(postgresErrorToAppError(pg('40001'))?.code).toBe('TRANSFER_CONFLICT')
    expect(isRetryableConflict(pg('40001'))).toBe(true)
  })

  it('treats a lock timeout as busy, not broken', () => {
    expect(postgresErrorToAppError(pg('55P03'))?.code).toBe('LOCK_TIMEOUT')
  })

  it('refuses to blame the caller for a CHECK violation', () => {
    // Returning null sends this down the "unhandled" path, which is a 500.
    // ck_accounts_balance_not_negative firing means OUR service let through a
    // transfer it should have refused. A 400 would hide our bug behind the
    // caller's name and keep it out of our own error alerts.
    expect(postgresErrorToAppError(pg('23514'))).toBeNull()
    expect(isRetryableConflict(pg('23514'))).toBe(false)
  })

  it('refuses to blame the caller for an append-only trigger firing', () => {
    expect(postgresErrorToAppError(pg('23001'))).toBeNull()
  })

  it('ignores things that are not Postgres errors', () => {
    expect(postgresErrorToAppError(new TypeError('oops'))).toBeNull()
    expect(postgresErrorToAppError(null)).toBeNull()
    expect(postgresErrorToAppError({ code: 'not-a-sqlstate' })).toBeNull()
  })
})

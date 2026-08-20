import { MAX_NOTE_LENGTH, MAX_TRANSFER_CRUMBS } from '@meowpay/shared'

import {
  type AccountSnapshot,
  decideTransfer,
  TRANSFER_REFUSAL_CODES,
  type TransferAttempt,
} from './transfer-rules'

const whiskers: AccountSnapshot = {
  id: 'acc-whiskers',
  catId: 'cat-whiskers',
  currency: 'TREAT',
  kind: 'CUSTOMER',
  balanceMinor: 50_000, // 500.00 treats
}

const mittens: AccountSnapshot = {
  id: 'acc-mittens',
  catId: 'cat-mittens',
  currency: 'TREAT',
  kind: 'CUSTOMER',
  balanceMinor: 25_000, // 250.00 treats
}

const treasury: AccountSnapshot = {
  id: 'acc-treasury',
  catId: 'cat-treasury',
  currency: 'TREAT',
  kind: 'ISSUER',
  balanceMinor: -85_000,
}

function attempt(overrides: Partial<TransferAttempt> = {}): TransferAttempt {
  return {
    source: whiskers,
    destination: mittens,
    amountMinor: 5_000,
    currency: 'TREAT',
    note: null,
    ...overrides,
  }
}

describe('a transfer that should work', () => {
  it('is allowed, and both new balances are worked out', () => {
    expect(decideTransfer(attempt())).toEqual({
      allowed: true,
      sourceBalanceAfter: 45_000,
      destinationBalanceAfter: 30_000,
    })
  })

  it('moves exactly the amount, no more and no less', () => {
    const decision = decideTransfer(attempt({ amountMinor: 1 }))

    expect(decision).toEqual({
      allowed: true,
      sourceBalanceAfter: 49_999,
      destinationBalanceAfter: 25_001,
    })
  })

  it('creates no money and destroys none', () => {
    const before = whiskers.balanceMinor + mittens.balanceMinor
    const decision = decideTransfer(attempt({ amountMinor: 12_345 }))

    expect(decision.allowed).toBe(true)
    if (decision.allowed) {
      expect(decision.sourceBalanceAfter + decision.destinationBalanceAfter).toBe(before)
    }
  })

  it('allows spending the whole balance, right down to zero', () => {
    const decision = decideTransfer(attempt({ amountMinor: 50_000 }))

    expect(decision).toEqual({
      allowed: true,
      sourceBalanceAfter: 0,
      destinationBalanceAfter: 75_000,
    })
  })

  it('allows a transfer from an account that has exactly enough', () => {
    const broke = { ...whiskers, balanceMinor: 500 }

    expect(decideTransfer(attempt({ source: broke, amountMinor: 500 })).allowed).toBe(true)
  })

  it('accepts a note right up to the limit', () => {
    const decision = decideTransfer(attempt({ note: 'x'.repeat(MAX_NOTE_LENGTH) }))

    expect(decision.allowed).toBe(true)
  })

  it('accepts the largest transfer the cap allows', () => {
    const rich = { ...whiskers, balanceMinor: MAX_TRANSFER_CRUMBS }
    const decision = decideTransfer(attempt({ source: rich, amountMinor: MAX_TRANSFER_CRUMBS }))

    expect(decision.allowed).toBe(true)
  })
})

describe('the amount', () => {
  it.each([0, -1, -50_000])('refuses %p', (amountMinor) => {
    expect(decideTransfer(attempt({ amountMinor }))).toEqual({
      allowed: false,
      refusal: { code: 'INVALID_AMOUNT', message: expect.any(String) },
    })
  })

  it('refuses a fraction of a crumb', () => {
    // There is no such thing as half a crumb, so there is nothing to round.
    expect(decideTransfer(attempt({ amountMinor: 12.5 })).allowed).toBe(false)
  })

  it.each([NaN, Infinity, -Infinity])('refuses %p before it can reach the arithmetic', (bad) => {
    const decision = decideTransfer(attempt({ amountMinor: bad }))

    expect(decision).toEqual({
      allowed: false,
      refusal: { code: 'INVALID_AMOUNT', message: expect.any(String) },
    })
  })

  it('refuses an amount too large for JavaScript to count exactly', () => {
    expect(decideTransfer(attempt({ amountMinor: Number.MAX_SAFE_INTEGER + 1 })).allowed).toBe(
      false,
    )
  })

  it('refuses anything over the per-transfer cap, even with the money to cover it', () => {
    const rich = { ...whiskers, balanceMinor: Number.MAX_SAFE_INTEGER }
    const decision = decideTransfer(attempt({ source: rich, amountMinor: MAX_TRANSFER_CRUMBS + 1 }))

    expect(decision).toEqual({
      allowed: false,
      refusal: { code: 'AMOUNT_TOO_LARGE', message: expect.any(String) },
    })
  })
})

describe('who is sending to whom', () => {
  it('refuses sending to yourself', () => {
    expect(decideTransfer(attempt({ destination: whiskers }))).toEqual({
      allowed: false,
      refusal: { code: 'SELF_TRANSFER_NOT_ALLOWED', message: expect.any(String) },
    })
  })

  it('refuses sending from the treasury, which would mint treats', () => {
    expect(decideTransfer(attempt({ source: treasury }))).toEqual({
      allowed: false,
      refusal: { code: 'ACCOUNT_NOT_TRANSFERABLE', message: expect.any(String) },
    })
  })

  it('refuses sending to the treasury, which would burn them', () => {
    expect(decideTransfer(attempt({ destination: treasury }))).toEqual({
      allowed: false,
      refusal: { code: 'ACCOUNT_NOT_TRANSFERABLE', message: expect.any(String) },
    })
  })

  it('treats two different accounts of the same cat as different accounts', () => {
    // The self-transfer rule is about the ACCOUNT, not the cat. A cat with two
    // currencies moving between them is a real thing, blocked here only
    // because the currencies differ.
    const secondWallet = { ...whiskers, id: 'acc-whiskers-2', currency: 'FISH' }
    const decision = decideTransfer(attempt({ destination: secondWallet }))

    expect(decision).toEqual({
      allowed: false,
      refusal: { code: 'CURRENCY_MISMATCH', message: expect.any(String) },
    })
  })
})

describe('currency', () => {
  it('refuses when the two accounts hold different currencies', () => {
    const fishWallet = { ...mittens, currency: 'FISH' }

    expect(decideTransfer(attempt({ destination: fishWallet }))).toEqual({
      allowed: false,
      refusal: { code: 'CURRENCY_MISMATCH', message: expect.any(String) },
    })
  })

  it('refuses when the request asks for a currency the accounts do not hold', () => {
    // Catches a client sending { amount: 500, currency: "FISH" } to two
    // treat wallets. Without this the treats would move under a fish label.
    expect(decideTransfer(attempt({ currency: 'FISH' }))).toEqual({
      allowed: false,
      refusal: { code: 'CURRENCY_MISMATCH', message: expect.any(String) },
    })
  })
})

describe('the note', () => {
  it('refuses a note past the limit, matching the database rule', () => {
    const decision = decideTransfer(attempt({ note: 'x'.repeat(MAX_NOTE_LENGTH + 1) }))

    expect(decision).toEqual({
      allowed: false,
      refusal: { code: 'NOTE_TOO_LONG', message: expect.any(String) },
    })
  })

  it('allows no note at all', () => {
    expect(decideTransfer(attempt({ note: null })).allowed).toBe(true)
  })
})

describe('not enough treats', () => {
  it('refuses one crumb more than the balance', () => {
    expect(decideTransfer(attempt({ amountMinor: 50_001 }))).toEqual({
      allowed: false,
      refusal: { code: 'INSUFFICIENT_FUNDS', message: 'Not enough treats.' },
    })
  })

  it('refuses when the account is empty', () => {
    const empty = { ...whiskers, balanceMinor: 0 }

    expect(decideTransfer(attempt({ source: empty, amountMinor: 1 })).allowed).toBe(false)
  })
})

describe('the order the checks run in', () => {
  // The order is part of the contract. A client that gets a fixable error
  // should be told about the fixable one, not about its balance.

  it('reports a bad amount before an empty balance', () => {
    const empty = { ...whiskers, balanceMinor: 0 }
    const decision = decideTransfer(attempt({ source: empty, amountMinor: 0 }))

    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.refusal.code).toBe('INVALID_AMOUNT')
  })

  it('reports a self-transfer before an insufficient balance', () => {
    const empty = { ...whiskers, balanceMinor: 0 }
    const decision = decideTransfer({
      source: empty,
      destination: empty,
      amountMinor: 999_999,
      currency: 'TREAT',
      note: null,
    })

    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.refusal.code).toBe('SELF_TRANSFER_NOT_ALLOWED')
  })

  it('reports a currency mismatch before an insufficient balance', () => {
    const empty = { ...whiskers, balanceMinor: 0 }
    const fishWallet = { ...mittens, currency: 'FISH' }
    const decision = decideTransfer(
      attempt({ source: empty, destination: fishWallet, amountMinor: 999_999 }),
    )

    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.refusal.code).toBe('CURRENCY_MISMATCH')
  })
})

describe('what this function honestly cannot do', () => {
  it('says yes twice to the same snapshot, which is why the caller must lock', () => {
    // This is not a bug. It is the honest answer to "given this balance, is
    // this allowed?". Two requests reading 500.00 at the same moment both get
    // a yes, and both spend it. Stopping that is the job of
    //     SELECT ... ORDER BY id FOR UPDATE
    // inside the transaction, not the job of a pure function.
    const first = decideTransfer(attempt({ amountMinor: 50_000 }))
    const second = decideTransfer(attempt({ amountMinor: 50_000 }))

    expect(first.allowed).toBe(true)
    expect(second.allowed).toBe(true)
  })

  it('does not change what it was given', () => {
    const input = attempt()
    const before = JSON.stringify(input)

    decideTransfer(input)

    expect(JSON.stringify(input)).toBe(before)
    expect(whiskers.balanceMinor).toBe(50_000)
  })
})

describe('an exhaustive sweep', () => {
  // Individual examples prove a case. A sweep proves the shape.
  const balances = [0, 1, 2, 99, 100, 4_999, 5_000, 5_001, 50_000, 1_000_000]
  const amounts = [-1, 0, 1, 2, 99, 100, 4_999, 5_000, 5_001, 50_000, 1_000_000]

  it('never allows a transfer that would leave the sender below zero', () => {
    // This is the same rule the database enforces with
    //   CHECK (kind = 'ISSUER' OR balance_minor >= 0)
    // Here we prove the service will never even try to break it.
    let allowedCount = 0

    for (const balanceMinor of balances) {
      for (const amountMinor of amounts) {
        const decision = decideTransfer(
          attempt({ source: { ...whiskers, balanceMinor }, amountMinor }),
        )

        if (decision.allowed) {
          allowedCount++
          expect(decision.sourceBalanceAfter).toBeGreaterThanOrEqual(0)
        }
      }
    }

    // Guard against the sweep passing because nothing was ever allowed.
    expect(allowedCount).toBeGreaterThan(20)
  })

  it('never creates or destroys a single crumb', () => {
    for (const balanceMinor of balances) {
      for (const amountMinor of amounts) {
        const source = { ...whiskers, balanceMinor }
        const before = source.balanceMinor + mittens.balanceMinor
        const decision = decideTransfer(attempt({ source, amountMinor }))

        if (decision.allowed) {
          expect(decision.sourceBalanceAfter + decision.destinationBalanceAfter).toBe(before)
        }
      }
    }
  })

  it('only ever returns whole crumbs', () => {
    for (const balanceMinor of balances) {
      for (const amountMinor of amounts) {
        const decision = decideTransfer(
          attempt({ source: { ...whiskers, balanceMinor }, amountMinor }),
        )

        if (decision.allowed) {
          expect(Number.isSafeInteger(decision.sourceBalanceAfter)).toBe(true)
          expect(Number.isSafeInteger(decision.destinationBalanceAfter)).toBe(true)
        }
      }
    }
  })

  it('only ever answers with a refusal code we have declared', () => {
    for (const balanceMinor of balances) {
      for (const amountMinor of amounts) {
        const decision = decideTransfer(
          attempt({ source: { ...whiskers, balanceMinor }, amountMinor }),
        )

        if (!decision.allowed) {
          expect(TRANSFER_REFUSAL_CODES).toContain(decision.refusal.code)
          expect(decision.refusal.message.length).toBeGreaterThan(0)
        }
      }
    }
  })
})

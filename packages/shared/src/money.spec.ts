import {
  CRUMBS_PER_TREAT,
  formatTreats,
  formatTreatsRaw,
  isCrumbAmount,
  MAX_TRANSFER_CRUMBS,
  parseTreats,
} from './money'

describe('the reason this file exists', () => {
  it('shows that decimal money in a float is not exact', () => {
    // This is not a joke about JavaScript. Java, Python and C all do this.
    expect(0.1 + 0.2).not.toBe(0.3)
    expect(0.1 + 0.2).toBe(0.30000000000000004)
  })

  it('shows that whole crumbs are exact', () => {
    expect(10 + 20).toBe(30)
  })

  it('shows why we do not multiply a parsed decimal by 100', () => {
    // The obvious way to turn "0.07" into crumbs. It is wrong.
    expect(Number('0.07') * 100).toBe(7.000000000000001)
    expect(Number('0.29') * 100).toBe(28.999999999999996)
    expect(Number('0.55') * 100).toBe(55.00000000000001)

    // What we actually do.
    expect(parseTreats('0.07')).toEqual({ ok: true, crumbs: 7 })
    expect(parseTreats('0.29')).toEqual({ ok: true, crumbs: 29 })
    expect(parseTreats('0.55')).toEqual({ ok: true, crumbs: 55 })
  })

  it('counts how often the float shortcut is wrong, across every amount up to 1000 treats', () => {
    let floatWrong = 0
    let ourWrong = 0

    for (let crumbs = 1; crumbs <= 100_000; crumbs++) {
      const text = formatTreatsRaw(crumbs)

      if (Number(text) * 100 !== crumbs) floatWrong++

      const parsed = parseTreats(text)
      if (!parsed.ok || parsed.crumbs !== crumbs) ourWrong++
    }

    // Roughly one amount in eleven. Not a rare edge case.
    expect(floatWrong).toBe(9175)

    // Ours is exact for every single one.
    expect(ourWrong).toBe(0)
  })

  it('shows that toFixed rounds the wrong way too', () => {
    // Half a paisa should round up. It does not, because 1.005 is really
    // 1.00499999999999989... in binary.
    expect((1.005).toFixed(2)).toBe('1.00')
  })
})

describe('isCrumbAmount', () => {
  it.each([0, 1, -1, 12345, Number.MAX_SAFE_INTEGER])('accepts %p', (value) => {
    expect(isCrumbAmount(value)).toBe(true)
  })

  it.each([1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '100', null, undefined, {}])(
    'rejects %p',
    (value) => {
      expect(isCrumbAmount(value)).toBe(false)
    },
  )
})

describe('formatTreatsRaw', () => {
  it.each([
    [0, '0.00'],
    [1, '0.01'],
    [9, '0.09'],
    [10, '0.10'],
    [99, '0.99'],
    [100, '1.00'],
    [12345, '123.45'],
    [50000, '500.00'],
    [-85000, '-850.00'],
    [-1, '-0.01'],
  ])('turns %p crumbs into %p', (crumbs, expected) => {
    expect(formatTreatsRaw(crumbs)).toBe(expected)
  })

  it('always shows two decimal places, so amounts line up in a column', () => {
    expect(formatTreatsRaw(500)).toBe('5.00')
    expect(formatTreatsRaw(505)).toBe('5.05')
  })

  it('refuses a value that is not whole crumbs', () => {
    expect(() => formatTreatsRaw(12.5)).toThrow(/whole number of crumbs/)
    expect(() => formatTreatsRaw(NaN)).toThrow(/whole number of crumbs/)
  })
})

describe('formatTreats', () => {
  it.each([
    [0, '0.00'],
    [99999, '999.99'],
    [100000, '1,000.00'],
    [1234567, '12,345.67'],
    [123456789, '1,234,567.89'],
    [-123456789, '-1,234,567.89'],
  ])('turns %p crumbs into %p for the screen', (crumbs, expected) => {
    expect(formatTreats(crumbs)).toBe(expected)
  })

  it('does not put a comma straight after a minus sign', () => {
    expect(formatTreats(-100000)).toBe('-1,000.00')
  })
})

describe('parseTreats', () => {
  it.each([
    ['12', 1200],
    ['12.3', 1230],
    ['12.34', 1234],
    ['0', 0],
    ['0.01', 1],
    ['0.10', 10],
    ['0.1', 10],
    ['000012.34', 1234],
    ['  12.34  ', 1234],
    ['1000000', 100_000_000],
  ])('reads %p as %p crumbs', (input, crumbs) => {
    expect(parseTreats(input)).toEqual({ ok: true, crumbs })
  })

  it.each([
    ['', 'EMPTY'],
    ['   ', 'EMPTY'],
    ['abc', 'NOT_A_NUMBER'],
    ['12abc', 'NOT_A_NUMBER'],
    ['12.', 'NOT_A_NUMBER'],
    ['.5', 'NOT_A_NUMBER'],
    ['1,234.50', 'NOT_A_NUMBER'],
    ['1e3', 'NOT_A_NUMBER'],
    ['Infinity', 'NOT_A_NUMBER'],
    ['12.345', 'TOO_MANY_DECIMAL_PLACES'],
    ['0.001', 'TOO_MANY_DECIMAL_PLACES'],
  ])('refuses %p with reason %p', (input, reason) => {
    expect(parseTreats(input)).toEqual({ ok: false, reason })
  })

  it('refuses a negative amount, so a send box cannot express one', () => {
    // "send -500 treats" would be a way to pull money OUT of someone else.
    expect(parseTreats('-500')).toEqual({ ok: false, reason: 'NOT_A_NUMBER' })
    expect(parseTreats('-0.01')).toEqual({ ok: false, reason: 'NOT_A_NUMBER' })
  })

  it('refuses a number too large for JavaScript to count exactly', () => {
    expect(parseTreats('99999999999999999999')).toEqual({ ok: false, reason: 'TOO_LARGE' })
    expect(parseTreats('9007199254740992')).toEqual({ ok: false, reason: 'TOO_LARGE' })
  })

  it('refuses an amount that only overflows AFTER being turned into crumbs', () => {
    // Exactly 15 digits, so it slips past the length guard. But multiplying by
    // 100 gives 99,999,999,999,999,900 - past the point where JavaScript
    // counts exactly. This is why there are two guards and not one.
    expect('999999999999999'.length).toBe(15)
    expect(Number.isSafeInteger(Number('999999999999999') * 100)).toBe(false)

    expect(parseTreats('999999999999999')).toEqual({ ok: false, reason: 'TOO_LARGE' })
  })

  it('accepts the largest amount that still fits exactly', () => {
    expect(parseTreats('90071992547409.91')).toEqual({ ok: true, crumbs: 9_007_199_254_740_991 })
  })

  it('never returns a fractional number of crumbs', () => {
    for (const input of ['0.01', '0.99', '12.34', '999.99', '1000.05']) {
      const result = parseTreats(input)

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(Number.isInteger(result.crumbs)).toBe(true)
      }
    }
  })
})

describe('parse and format round-trip', () => {
  it('gets the same crumbs back after formatting and reading again', () => {
    const values = [0, 1, 7, 99, 100, 101, 999, 1000, 12345, 99999, 100000, 123456789]

    for (const crumbs of values) {
      const printed = formatTreatsRaw(crumbs)
      const readBack = parseTreats(printed)

      expect(readBack).toEqual({ ok: true, crumbs })
    }
  })

  it('survives a thousand values in a row without drifting', () => {
    // The float version of this loop drifts. This one cannot.
    for (let crumbs = 0; crumbs < 1000; crumbs++) {
      expect(parseTreats(formatTreatsRaw(crumbs))).toEqual({ ok: true, crumbs })
    }
  })
})

describe('the constants match the rest of the system', () => {
  it('uses 100 crumbs per treat, like paisa to a rupee', () => {
    expect(CRUMBS_PER_TREAT).toBe(100)
  })

  it('caps a single transfer at 1,000,000.00 treats', () => {
    expect(formatTreats(MAX_TRANSFER_CRUMBS)).toBe('1,000,000.00')
  })
})

import { generateRequestId, resolveRequestId } from './request-id'

describe('generateRequestId', () => {
  it('is readable enough to quote to support', () => {
    expect(generateRequestId()).toMatch(/^req_[0-9a-f]{16}$/)
  })

  it('gives a different id every time', () => {
    const ids = new Set(Array.from({ length: 1000 }, generateRequestId))

    expect(ids.size).toBe(1000)
  })
})

describe('resolveRequestId', () => {
  it('keeps a sensible id the caller sent, so one click can be followed end to end', () => {
    expect(resolveRequestId('web_01hq2x9v8k3m4n5p')).toBe('web_01hq2x9v8k3m4n5p')
    expect(resolveRequestId('req_8f3a2c1d4e5b6a70')).toBe('req_8f3a2c1d4e5b6a70')
  })

  it('refuses a header with a newline, which could write fake log lines', () => {
    // Log injection: the caller's newline ends our log line and begins one
    // that looks like a real, successful transfer.
    const injected = 'abcdefgh\nBOGUS transfer completed'

    expect(resolveRequestId(injected)).not.toBe(injected)
    expect(resolveRequestId(injected)).toMatch(/^req_[0-9a-f]{16}$/)
  })

  it.each([
    ['a carriage return', 'abcdefgh\r\nfake'],
    ['a tab', 'abcdefgh\tfake'],
    ['a space', 'abc defgh'],
    ['a bell character', `abcdefgh${String.fromCharCode(7)}`],
    ['a null byte', `abcdefgh${String.fromCharCode(0)}`],
    ['a terminal escape sequence', `abcdefgh${String.fromCharCode(27)}[31m`],
    ['a slash, which could look like a path', 'abcdefgh/../../etc'],
    ['too short', 'abc'],
    ['too long', 'x'.repeat(129)],
    ['empty', ''],
  ])('refuses %s', (_reason, value) => {
    expect(resolveRequestId(value)).toMatch(/^req_[0-9a-f]{16}$/)
  })

  it.each([undefined, null, 42, {}, ['abcdefgh']])('generates one when given %p', (value) => {
    expect(resolveRequestId(value)).toMatch(/^req_[0-9a-f]{16}$/)
  })

  it('accepts the longest id it is willing to take', () => {
    const longest = 'x'.repeat(128)

    expect(resolveRequestId(longest)).toBe(longest)
  })
})

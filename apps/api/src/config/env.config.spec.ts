import { validateEnv } from './env.config'

const validEnv = {
  NODE_ENV: 'test',
  API_PORT: '3001',
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5434',
  POSTGRES_USER: 'meowpay',
  POSTGRES_PASSWORD: 'meowpay',
  POSTGRES_DB: 'meowpay',
}

describe('validateEnv', () => {
  it('accepts a complete set of settings and turns ports into numbers', () => {
    const env = validateEnv(validEnv)

    expect(env.POSTGRES_PORT).toBe(5434)
    expect(typeof env.POSTGRES_PORT).toBe('number')
    expect(env.LOG_FORMAT).toBe('pretty')
  })

  it('refuses to start when a required setting is missing', () => {
    const { POSTGRES_PASSWORD, ...incomplete } = validEnv

    expect(() => validateEnv(incomplete)).toThrow(/POSTGRES_PASSWORD/)
  })

  it('refuses a port that is not a positive number', () => {
    expect(() => validateEnv({ ...validEnv, POSTGRES_PORT: '-1' })).toThrow(/POSTGRES_PORT/)
  })
})

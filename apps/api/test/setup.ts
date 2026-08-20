/**
 * Runs before any test file is loaded.
 *
 * Setting these inside a `beforeAll` is too late: the moment a spec imports
 * AppModule, Nest reads the settings and builds the logger. Test output then
 * fills with colourful request logs, and a real failure is buried in it.
 *
 * Set LOG_LEVEL=info when you want to watch the SQL fly:
 *     LOG_LEVEL=info pnpm --filter @meowpay/api test
 */
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'silent'
process.env.LOG_FORMAT = 'json'
process.env.NODE_ENV = 'test'

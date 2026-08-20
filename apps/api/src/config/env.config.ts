import { z } from 'zod'

/**
 * Every setting the API needs, and the shape it must have.
 *
 * We check this once, at boot. If something is missing or wrong, the app
 * refuses to start and tells you exactly which line is bad.
 *
 * The alternative - reading process.env wherever we need it - fails much
 * later and much more quietly. A missing password would look like a database
 * timeout at 2am instead of a clear message at startup.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(3001),

  POSTGRES_HOST: z.string().min(1),
  POSTGRES_PORT: z.coerce.number().int().positive(),
  POSTGRES_USER: z.string().min(1),
  POSTGRES_PASSWORD: z.string().min(1),
  POSTGRES_DB: z.string().min(1),

  LOG_FORMAT: z.enum(['pretty', 'json']).default('pretty'),
  // `silent` is a real pino level, meaning "write nothing". The test suite
  // uses it. Leaving it out of this list made every integration test fail at
  // boot - which is the env check doing exactly its job, just to a list that
  // was missing an entry.
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('debug'),
})

export type Env = z.infer<typeof envSchema>

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw)

  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n')

    throw new Error(
      `\nBad or missing environment settings:\n${problems}\n\n` +
        `Fix: copy .env.example to .env in the repository root, then try again.\n`,
    )
  }

  return result.data
}

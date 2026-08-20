// Must be first: TypeORM and NestJS decorators both read this at import time.
import 'reflect-metadata'

import { RequestMethod } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { NestFactory } from '@nestjs/core'
import { Logger } from 'nestjs-pino'

import { AppModule } from './app.module'
import type { Env } from './config/env.config'

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    // Deliberately NOT `bufferLogs: true`.
    //
    // Buffering holds every log line in memory until `useLogger` runs, which
    // makes the first few start-up lines match the format of all the rest.
    // That is worth very little. What it costs is a lot: if start-up fails
    // before `useLogger` - a bad setting, an unreachable database, a broken
    // entity - the buffer is never flushed and the process dies having
    // printed nothing at all.
    //
    // We hit exactly that during this phase: twenty seconds of hanging, zero
    // bytes on stdout. In production that is an operator staring at a
    // crash-looping container with no reason given. A few start-up lines in
    // Nest's own format is a cheap price for always knowing why.
    bufferLogs: false,
  })

  // Replace Nest's own logger with pino from here on, so framework messages
  // and our messages end up in one stream, in one format, with one request id.
  app.useLogger(app.get(Logger))

  const config = app.get(ConfigService<Env, true>)

  // Every business endpoint lives under /v1 so we can ship a /v2 later
  // without breaking apps that are already installed on phones.
  // /healthz stays outside the version, because it is about the process,
  // not about the business.
  app.setGlobalPrefix('v1', {
    exclude: [{ path: 'healthz', method: RequestMethod.GET }],
  })

  app.enableCors({
    origin: true,
    allowedHeaders: ['Content-Type', 'X-Cat-Id', 'Idempotency-Key', 'X-Request-Id'],
    // The browser can only read headers we allow it to read. The request id
    // is how a user reports "this failed" and support finds the exact logs.
    exposedHeaders: ['X-Request-Id'],
  })

  // On Ctrl+C, finish in-flight requests and close the database pool cleanly
  // instead of dropping connections mid-transaction.
  app.enableShutdownHooks()

  const port = config.getOrThrow<number>('API_PORT')
  await app.listen(port)

  const logger = app.get(Logger)
  logger.log(`MeowPay API listening on http://localhost:${port}`)
  logger.log(`Health check: http://localhost:${port}/healthz`)
}

void bootstrap().catch((error: unknown) => {
  // This matters more than it looks.
  //
  // `bufferLogs: true` holds every log line in memory until `useLogger` runs.
  // If start-up fails BEFORE that line - a bad setting, an unreachable
  // database, a broken entity - the buffer is never flushed and the process
  // dies having printed absolutely nothing.
  //
  // We hit exactly that: a container that hung for twenty seconds and wrote
  // zero bytes to stdout. In production that is an operator staring at a
  // crash-looping pod with no reason given.
  //
  // So the last resort writes straight to stderr, with no Nest and no pino
  // in the way.
  console.error('MeowPay API failed to start.')
  console.error(error)
  process.exit(1)
})

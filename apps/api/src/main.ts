// Must be first: TypeORM and NestJS decorators both read this at import time.
import 'reflect-metadata'

import { Logger, RequestMethod } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { NestFactory } from '@nestjs/core'

import { AppModule } from './app.module'
import type { Env } from './config/env.config'

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: false })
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
    // The browser can only read headers we allow it to read. The request id
    // is how a user reports "this failed" and support finds the exact logs.
    exposedHeaders: ['X-Request-Id'],
  })

  // On Ctrl+C, finish in-flight requests and close the database pool cleanly
  // instead of dropping connections mid-transaction.
  app.enableShutdownHooks()

  const port = config.getOrThrow<number>('API_PORT')
  await app.listen(port)

  Logger.log(`MeowPay API listening on http://localhost:${port}`, 'Bootstrap')
  Logger.log(`Health check:              http://localhost:${port}/healthz`, 'Bootstrap')
}

void bootstrap()

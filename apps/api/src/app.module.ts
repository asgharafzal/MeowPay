import { Module } from '@nestjs/common'
import { APP_FILTER } from '@nestjs/core'
import { ConfigModule } from '@nestjs/config'

import { AccountsModule } from './accounts/accounts.module'
import { AuthModule } from './auth/auth.module'
import { CatsModule } from './cats/cats.module'
import { MeModule } from './me/me.module'
import { TransfersModule } from './transfers/transfers.module'
import { validateEnv } from './config/env.config'
import { AllExceptionsFilter } from './common/errors/all-exceptions.filter'
import { LoggingModule } from './common/logging/logger.module'
import { DatabaseModule } from './database/database.module'
import { HealthModule } from './health/health.module'

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // The .env lives in the repository root, so both the api and the web
      // app read the same one. Paths are relative to where the process starts.
      envFilePath: ['../../.env', '.env'],
      validate: validateEnv,
      cache: true,
    }),
    LoggingModule,
    DatabaseModule,
    AuthModule,
    HealthModule,

    // The business endpoints.
    AccountsModule,
    CatsModule,
    TransfersModule,
    MeModule,
  ],
  providers: [
    // Registered here rather than with app.useGlobalFilters() in main.ts,
    // because this way Nest injects the logger into it. A filter that cannot
    // log is a filter that swallows the reason for every 500.
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}

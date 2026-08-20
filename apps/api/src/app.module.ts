import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'

import { validateEnv } from './config/env.config'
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
    DatabaseModule,
    HealthModule,
  ],
})
export class AppModule {}

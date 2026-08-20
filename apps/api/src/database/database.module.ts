import { Module } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { TypeOrmModule } from '@nestjs/typeorm'

import type { Env } from '../config/env.config'

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      // `getOrThrow` rather than `get`: the settings were already checked by
      // validateEnv at boot, so anything missing here is a bug worth a crash,
      // not an `undefined` quietly handed to the database driver.
      useFactory: (config: ConfigService<Env, true>) => ({
        type: 'postgres' as const,
        host: config.getOrThrow<string>('POSTGRES_HOST'),
        port: config.getOrThrow<number>('POSTGRES_PORT'),
        username: config.getOrThrow<string>('POSTGRES_USER'),
        password: config.getOrThrow<string>('POSTGRES_PASSWORD'),
        database: config.getOrThrow<string>('POSTGRES_DB'),

        // Pick up entity classes as feature modules register them.
        autoLoadEntities: true,

        // ---------------------------------------------------------------
        // NEVER set this to true.
        //
        // `synchronize` lets TypeORM reshape the tables to match the entity
        // classes on every boot. It is happy to DROP a column it does not
        // recognise - and with it, the money history in that column.
        //
        // Every change to the tables goes through a migration file that is
        // written by hand, reviewed, and kept in git.
        // ---------------------------------------------------------------
        synchronize: false,

        // Migrations are run on purpose with `pnpm db:migrate`, never
        // automatically on boot. Two servers starting at once must not
        // race each other to change the same table.
        migrationsRun: false,

        // Show the SQL while developing so the row locks are visible.
        logging:
          config.getOrThrow<string>('NODE_ENV') === 'development' ? ['error', 'warn'] : ['error'],

        // Fail fast instead of hanging a request forever on a dead database.
        connectTimeoutMS: 5_000,
      }),
    }),
  ],
})
export class DatabaseModule {}

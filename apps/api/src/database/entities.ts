import { Account } from '../accounts/account.entity'
import { Cat } from '../cats/cat.entity'
import { IdempotencyKey } from '../idempotency/idempotency-key.entity'
import { LedgerEntry } from '../transfers/ledger-entry.entity'
import { Transfer } from '../transfers/transfer.entity'

/**
 * Every entity, in one list.
 *
 * Both the running app and the TypeORM command line read this, so they can
 * never disagree about what the database looks like.
 *
 * We do NOT use `autoLoadEntities: true`. It only picks up entities that some
 * module happened to register with `TypeOrmModule.forFeature()`, which makes
 * the entity list a side effect of which features are wired up. That bit us:
 * AuthModule registers Cat, Cat has a relation to Account, Account was not
 * registered by anyone yet, and the app died at start-up with
 *
 *     Entity metadata for Cat#accounts was not found
 *
 * An explicit list has no such ordering problem.
 */
export const ENTITIES = [Cat, Account, Transfer, LedgerEntry, IdempotencyKey]

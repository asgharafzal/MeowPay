# MeowPay

One cat sends treats to another. A thin, correct vertical slice of a payments system.

> This README grows with each phase. Right now it covers running the project locally.

## What is here today

| Piece                                     | Status     |
| ----------------------------------------- | ---------- |
| Postgres 18 via Docker                    | ✅ running |
| NestJS API boots                          | ✅         |
| `GET /healthz` (checks the real database) | ✅         |
| Database schema                           | phase 2    |
| Transfers                                 | phase 6    |
| Web app                                   | phase 9    |

## You need

- **Node 20.11+** (this repo is developed on Node 24 - see `.nvmrc`)
- **pnpm 9+** (`corepack enable` if you do not have it)
- **Docker** with Compose v2

## Run it from a clean clone

```bash
pnpm install
cp .env.example .env        # safe local defaults, no real secrets
pnpm db:up                  # starts Postgres 18, waits until it is really ready
pnpm db:migrate             # creates the tables, rules and triggers
pnpm db:seed                # four demo cats with opening balances
pnpm api:dev                # starts the API on http://localhost:3001
```

Then check it is alive:

```bash
curl -s http://localhost:3001/healthz
```

```json
{
  "status": "ok",
  "uptimeSeconds": 1,
  "database": { "status": "up", "latencyMs": 0.65, "server": "PostgreSQL 18.6" }
}
```

If the database is down, the same endpoint returns **503** with
`"database": { "status": "down", ... }`. A health check that stays green while
the database is unreachable is worse than no health check at all.

## Everyday commands

| Command          | What it does                                          |
| ---------------- | ----------------------------------------------------- |
| `pnpm db:up`     | Start Postgres and wait for it to accept queries      |
| `pnpm db:down`   | Stop Postgres, keep the data                          |
| `pnpm db:reset`  | Stop Postgres and **wipe** the data, then start fresh |
| `pnpm db:psql`   | Open a SQL prompt inside the container                |
| `pnpm api:dev`   | Run the API with reload on save                       |
| `pnpm api:test`  | Run the tests                                         |
| `pnpm typecheck` | Type-check every package                              |
| `pnpm lint`      | Lint every package                                    |

## A note on ports

The database is published on **5434**, not the usual 5432. Many machines
already run a Postgres of their own on 5432, and 5433 is a common second
choice. Change `POSTGRES_PORT` in `.env` if 5434 clashes too.

## Money is stored as whole numbers

**1 treat = 100 crumbs**, exactly like 1 rupee = 100 paisa. Balances and amounts
are `BIGINT` counts of crumbs, never decimals.

Decimals in a computer are not exact. `0.1 + 0.2` is `0.30000000000000004` in
every mainstream language. A balance check built on that can refuse a cat who
has exactly enough.

This is not a rare edge case. Of the 100,000 amounts from `0.01` to `1000.00`,
**9,175 of them** come out wrong if you turn text into crumbs the obvious way:

```js
Number('0.07') * 100 //  7.000000000000001
Number('0.29') * 100 // 28.999999999999996
Number('0.55') * 100 // 55.00000000000001
```

Roughly one amount in eleven. `Math.round` would paper over those, but rounding
is a decision and every decision is a place to be wrong - compare
`(1.005).toFixed(2)`, which gives `"1.00"` rather than `"1.01"`.

So `parseTreats` splits the string on the dot and does whole-number arithmetic
on the two halves. **The value never passes through a float at all.** There is
a test that runs all 100,000 amounts and proves ours is exact for every one.

The decimal point is a display choice, like a date format. It is added when we
print and removed when we read. It is never stored.

## The rules are pure functions

Whether a transfer is allowed lives in `decideTransfer()` - no database, no
HTTP, no clock. Same input, same answer, every time.

That keeps two hard things apart. The rules are exhaustively tested in
milliseconds (100% branch coverage). The locking is one line of SQL in one
place. Tangled together they would be neither.

The check order is part of the contract, cheapest and most permanent first:

| #   | Check                                   | Refusal code                |
| --- | --------------------------------------- | --------------------------- |
| 1   | Is the amount whole crumbs, above zero? | `INVALID_AMOUNT`            |
| 2   | Is it within the per-transfer cap?      | `AMOUNT_TOO_LARGE`          |
| 3   | Are the two accounts different?         | `SELF_TRANSFER_NOT_ALLOWED` |
| 4   | Are both accounts customer wallets?     | `ACCOUNT_NOT_TRANSFERABLE`  |
| 5   | Do the currencies line up?              | `CURRENCY_MISMATCH`         |
| 6   | Is the note short enough?               | `NOTE_TOO_LONG`             |
| 7   | **Is there enough money?**              | `INSUFFICIENT_FUNDS`        |

Balance goes last on purpose. It is the only check whose answer changes from
one second to the next. Everything above it is right or wrong forever, so a
client that gets one of those errors knows retrying will not help.

`decideTransfer` cannot stop two transfers racing each other, and does not try.
Given the same balance it says yes twice - the honest answer to the question it
was asked. Stopping the race is the caller's job, with
`SELECT ... ORDER BY id FOR UPDATE` inside the transaction.

## The data model

```
cats ──────< accounts ──────< ledger_entries >────── transfers
                  │                                      │
                  └──────< idempotency_keys >────────────┘
```

| Table              | What it holds                                                                          |
| ------------------ | -------------------------------------------------------------------------------------- |
| `cats`             | Who is sending and receiving. `@whiskers` is the public address; the UUID is internal. |
| `accounts`         | One wallet per cat per currency. Holds the **cached** balance.                         |
| `transfers`        | The instruction: move this much from here to there.                                    |
| `ledger_entries`   | **The truth.** Append-only. Two rows per completed transfer: one DEBIT, one CREDIT.    |
| `idempotency_keys` | "I already answered this request, here is the same answer."                            |

### Where does the money come from?

There is one **ISSUER** account, `@treasury`. Every opening balance is a real
transfer out of it, with the same two ledger entries as any other transfer.

That matters. The easy way to seed a payments app is
`UPDATE accounts SET balance = 50000` - and it is wrong, because a balance that
appeared from nowhere has no matching debit. The reconciliation test would then
be checking a number against a ledger that never explains it.

After seeding, `@treasury` sits at **-850.00 treats**. That is not a bug. It is
exactly what "850.00 treats exist in this system" looks like in double-entry.

### Rules the database refuses to break

These are constraints and triggers, not application code. Application code can
be walked around - by a migration, a background job, or a psql window. The
database cannot.

| Rule                                | What it stops                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| `ck_accounts_balance_not_negative`  | Overdraft. A customer wallet can never go below zero.                          |
| `uq_accounts_cat_currency`          | Two treat wallets for one cat, so "what is your balance" has no single answer. |
| `uq_ledger_one_entry_per_direction` | Two DEBITs for one transfer - the classic "money from nothing" bug.            |
| `ck_transfers_amount_positive`      | Sending 0, or sending -500 to pull money _out_ of someone.                     |
| `ck_transfers_not_self`             | Sending to yourself, which would lock one row twice.                           |
| Triggers on `ledger_entries`        | `UPDATE`, `DELETE` **and** `TRUNCATE`. History cannot be edited or erased.     |
| `pk_idempotency_keys (cat_id, key)` | Two rows for one key - and it doubles as the race guard.                       |

TRUNCATE needs its own trigger because it removes rows without looking at them,
so row-level triggers never fire. Without it, the whole ledger could be wiped
by one word.

## Layout

```
apps/
  api/
    src/
      cats/          Cat entity
      accounts/      Account entity
      transfers/     Transfer + LedgerEntry entities
      idempotency/   IdempotencyKey entity
      common/        shared helpers (money mapping, query results)
      config/        settings, checked at boot
      database/      migrations, seed, CLI data source
      health/        GET /healthz
packages/
  shared/            money maths + limits, used by the API and the web app
docker-compose.yml
.env.example
```

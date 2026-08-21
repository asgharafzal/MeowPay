# MeowPay

One cat sends treats to another. A thin, correct vertical slice of a payments
system — real backend, real database, real money rules.

Built as a take-home. The interesting part is not the feature; it is the five
ways money is hard, done properly:

|                         |                                                                               |
| ----------------------- | ----------------------------------------------------------------------------- |
| **Integer money**       | `BIGINT` crumbs, never decimals. One amount in eleven is wrong the other way. |
| **Double-entry ledger** | Two rows per transfer, append-only, enforced by triggers.                     |
| **Atomicity**           | One transaction. Money never leaves one wallet without arriving in the other. |
| **Concurrency**         | `SELECT … ORDER BY id FOR UPDATE`. 20 simultaneous sends, exactly 12 succeed. |
| **Idempotency**         | A double-tap pays once. A refusal replays as a refusal.                       |

There is a full write-up of every decision and its trade-off in
**[docs/DECISIONS.md](docs/DECISIONS.md)**, and how AI was used in
**[docs/AI-USAGE.md](docs/AI-USAGE.md)**.

---

## Run it from a clean clone

You need **Node 20.11+**, **pnpm 9+** (`corepack enable`), and **Docker** with
Compose v2.

```bash
pnpm install
cp .env.example .env        # safe local defaults, no real secrets
pnpm db:up                  # Postgres 18, waits until it really answers
pnpm db:migrate             # tables, constraints, triggers
pnpm db:seed                # four demo cats with opening balances
pnpm dev                    # API on :3001, web on :3000
```

Open **http://localhost:3000** and pick a cat.

```
  handle      name               kind      balance
  @treasury   MeowPay Treasury   ISSUER     -850.00
  @whiskers   Whiskers           CUSTOMER    500.00
  @mittens    Mittens            CUSTOMER    250.00
  @shadow     Shadow             CUSTOMER    100.00
  @luna       Luna               CUSTOMER      0.00
```

> The database is published on port **5434**, not 5432 — many machines already
> run a Postgres of their own. Change `POSTGRES_PORT` in `.env` if that clashes
> too.

### Check it works

```bash
curl -s http://localhost:3001/healthz     # 200 with real query latency, 503 if the DB is down
pnpm test                                 # 278 tests (needs the database up)
pnpm db:reconcile                         # 9 checks that the books add up
```

---

## What to look at first

If you only read four files:

| File                                                                                    | Why                                                                     |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [`migrations/…-InitialSchema.ts`](apps/api/src/database/migrations)                     | Every money rule as a database constraint, with the bug each one stops. |
| [`transfer-execution.service.ts`](apps/api/src/transfers/transfer-execution.service.ts) | The transfer: one transaction, ordered row locks, two ledger entries.   |
| [`transfer-rules.ts`](apps/api/src/transfers/transfer-rules.ts)                         | Every "is this allowed" decision, pure and 100% covered.                |
| [`invariants.ts`](apps/api/src/database/invariants.ts)                                  | The nine rules that must be true about the money, always.               |

---

## The API

Everything under `/v1` needs `X-Cat-Id`. `POST /v1/transfers` also needs
`Idempotency-Key`.

| Endpoint                                 |                                                                                                                |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                           | 200 if the database answered, 503 if not. Not versioned.                                                       |
| `GET /v1/cats`                           | Who you can send treats to. Never includes `@treasury`.                                                        |
| `GET /v1/me/account`                     | Your balance, in crumbs.                                                                                       |
| `GET /v1/me/transactions?limit=&cursor=` | Your history, newest first.                                                                                    |
| `GET /v1/transfers/:id`                  | One receipt, with both sides of the double entry.                                                              |
| `POST /v1/transfers`                     | Send treats. 201 with the finished transfer.                                                                   |
| `GET /v1/demo/cats`                      | **Demo only** — the sign-in screen needs a cat list before you are signed in. Deleted the day sign-in is real. |

```bash
CAT=$(docker compose exec -T db psql -U meowpay -d meowpay -tAc \
  "SELECT id FROM cats WHERE handle='@whiskers';" | tr -d '\r')

curl -s -X POST http://localhost:3001/v1/transfers \
  -H "X-Cat-Id: $CAT" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"toHandle":"@mittens","amountMinor":12345,"note":"for the fish"}'
```

Every error has the same shape — a stable `code` for programs, a changeable
`message` for humans, and a `requestId` for support:

```json
{
  "code": "INSUFFICIENT_FUNDS",
  "message": "Not enough treats.",
  "requestId": "req_8f3a2c1d4e5b6a70"
}
```

---

## Layout

```
apps/
  api/          NestJS · TypeORM · Postgres 18
  web/          Next.js · React · Tailwind · TanStack Query
packages/
  shared/       money maths, limits and API types — used by both
docs/           decisions, trade-offs, AI usage
```

---

## Everyday commands

| Command                        |                                                         |
| ------------------------------ | ------------------------------------------------------- |
| `pnpm dev`                     | API and web together                                    |
| `pnpm db:up` / `db:down`       | Start / stop Postgres (data kept)                       |
| `pnpm db:reset`                | Stop Postgres and **wipe** the data                     |
| `pnpm db:migrate` / `db:seed`  | Apply migrations / reload demo cats                     |
| `pnpm db:reconcile`            | **Check the books.** Non-zero exit if anything is wrong |
| `pnpm db:psql`                 | A SQL prompt inside the container                       |
| `pnpm test`                    | Every test, all packages                                |
| `pnpm typecheck` / `pnpm lint` | Across all packages                                     |

---

## What I skipped, and why

The brief asked for a small correct slice over a large shaky one, so these were
left out on purpose rather than forgotten.

| Skipped                                                   | Why                                                                                                                                                                                                        |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Real authentication**                                   | `X-Cat-Id` is a header with no secret — anyone who knows a cat's id can act as them. It sits behind a real Nest guard, so swapping it for a verified JWT changes one `canActivate` and one browser header. |
| **PENDING / settlement states**                           | Both accounts are internal, so the money never leaves the system and there is nothing to wait for. Needed the moment one leg is a real bank.                                                               |
| **Holds / available balance**                             | Same reason. No authorisation window when settlement is instant.                                                                                                                                           |
| **Multi-currency and FX**                                 | The schema already carries `currency` and refuses mismatches. Rates, rounding and spread are their own project.                                                                                            |
| **Reversals**                                             | The design supports them — write an opposite pair, never edit. Not built.                                                                                                                                  |
| **Scheduled key cleanup**                                 | The query and its index exist (`deleteExpired`, `ix_idempotency_keys_created_at`). No scheduler in this slice.                                                                                             |
| **Paging in the web UI**                                  | The API does cursor paging properly and is tested; the wallet screen shows the most recent page only.                                                                                                      |
| **Rate limiting, webhooks, notifications, admin screens** | Not part of the slice.                                                                                                                                                                                     |

---

## Notes for a reviewer

- **The backend is real.** Postgres 18 in Docker, hand-written migrations, no
  mocks anywhere in the test suite — the tests boot the actual app against the
  actual database, because row locks and constraints are the whole point.
- **`pnpm test` needs the database up.** That is a real cost, and it buys the
  only kind of evidence worth having here.
- **The commit history is meant to be read.** Ten commits, one per stage, each
  one green on its own.

# 🐱 MeowPay — the "send treats" slice

A thin vertical slice of a digital wallet for cats: one cat sends **treats** to another, from a real Postgres-backed API through a web UI. Built for the SadaPay fullstack take-home.

## What's here

- **`api/`** — Fastify + TypeScript + Drizzle ORM. The transfer engine: validation, idempotency, and a double-entry ledger written inside a row-locked Postgres transaction.
- **`web/`** — Next.js + React. Cat switcher, balance, send-treats form, transfer history.
- **`docker-compose.yml`** — Postgres 16 (the only thing dockerized — the tool is used where it earns its keep).

## Run it from a clean clone

Prerequisites: Node 20+, Docker.

```bash
# 1. Start Postgres (host port 5433, to avoid clashing with any local Postgres)
docker compose up -d

# 2. API — migrate, seed, run   (http://localhost:3001)
cd api
npm install
npm run db:setup     # applies migrations + seeds 5 cats with balances
npm run dev

# 3. Web — in a second terminal   (http://localhost:3000)
cd web
npm install
npm run dev
```

Open http://localhost:3000, pick a cat to act as, and send treats.

### Tests

```bash
cd api
npm test
```

Tests run against the **real dockerized Postgres** (no mocks — they prove database behavior, so mocking the database would prove nothing). Note: the test suite truncates and reseeds its own data; run `npm run db:seed` afterwards if you want the demo cats back.

## Design decisions

**Money is integers.** Treats are whole-number `bigint` units. No floats anywhere near an amount — floating-point money drifts.

**The ledger is the source of truth.** Every transfer writes two append-only `ledger_entries` (debit −n, credit +n, summing to zero). The `accounts.balance` column is a **cached** value for fast reads; a test asserts it always equals the sum of the account's ledger entries. If they ever disagreed, the ledger wins. This also makes reversals a future compensating entry, not an update.

**Overdraw is impossible at three layers** (defense in depth):

1. **App validation** — positive integer amount, no self-transfer, cats must exist.
2. **Transaction + locking** — each transfer runs in one DB transaction that takes `SELECT … FOR UPDATE` on both account rows **in deterministic id order** (so opposing transfers can't deadlock), checks the balance inside the lock, then writes transfer + ledger entries + balance updates atomically.
3. **DB constraints** — `CHECK (balance >= 0)`, `CHECK (amount > 0)`, `CHECK (from <> to)`, unique idempotency key. Even a buggy app layer can't persist an overdraw.

**Idempotency, Stripe-style.** `POST /transfers` requires an `Idempotency-Key` header. Replaying the same key + same payload returns the **original transfer** (HTTP 200, `replayed: true`) — money moves once. The same key with a *different* payload is rejected (`IDEMPOTENCY_CONFLICT`, 422) via a stored request hash. Two concurrent requests racing on the same new key are settled by the unique constraint — the loser returns the winner's stored result. The UI generates one key per attempt and regenerates it when the payload changes or a transfer succeeds, so a retry of a failed send is always safe.

**Machine-readable errors.** The API returns `{ error: { code, message } }` — `INVALID_AMOUNT` (400), `SELF_TRANSFER` (400), `CAT_NOT_FOUND` (404), `INSUFFICIENT_FUNDS` (422), `IDEMPOTENCY_CONFLICT` (422), `IDEMPOTENCY_KEY_REQUIRED` (400). The UI maps codes to friendly copy instead of echoing server text.

### What the tests prove

- **No overdraw under concurrency**: 10 parallel transfers of 20 from a balance of 100 → exactly 5 succeed, balance lands on exactly 0, never negative.
- **No deadlock**: simultaneous A→B and B→A transfers all complete (deterministic lock ordering).
- **Idempotency**: replay moves money once; a 5-way race on one key produces exactly one transfer.
- **Ledger invariant**: after arbitrary transfers, every cached balance equals its ledger sum, and every transfer's entries sum to zero.
- **Validation**: zero/negative/fractional amounts, self-transfer, unknown cats.

## Skipped deliberately (and why)

| Skipped | Why |
|---|---|
| Auth / KYC | The slice being demonstrated is money movement, not identity. The cat switcher stands in; session auth would attach at the API boundary (replace `fromCatId` in the body with the authenticated cat). |
| Multi-currency, fees, FX | One currency, whole units. A `currency` column on accounts/transfers is the extension point. |
| Async settlement (outbox/queues) | At this scale one ACID transaction is simpler and strictly more correct. The outbox pattern is the path once transfers need side effects (notifications, webhooks). |
| Reversals / refunds | The append-only ledger makes a reversal a compensating entry, not an update — the design anticipates it without implementing it. |
| Transfer limits / fraud checks | Would slot in as a step between validation and the locked transaction. |
| Dockerizing the API/web | Only the database needs environment reproducibility; `npm run dev` is faster for everything else. |

## How AI was used

This project was built with Claude Code (Anthropic's CLI agent). The workflow:

1. **Planning first** — the assignment PDF was read by the agent, scope was decided in a Q&A (stack, database, auth scope, extras), and a phased plan with a correctness-first design (ledger, idempotency, locking) was written before any code.
2. **Agent-driven implementation** — the agent scaffolded infra, wrote the schema/service/routes/tests/UI phase by phase, and verified each phase (curl smoke tests, real-DB test suite, browser check) before moving on.
3. **Human-owned decisions** — stack choice, scope cuts (no auth, no async settlement), and the ledger-over-balance-column design were explicit decisions made in the planning conversation, not agent defaults.

Every design decision above is one I can explain and defend without the agent in the room.

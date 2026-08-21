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
pnpm dev                    # starts the API (3001) and the web app (3000)
```

Then open **http://localhost:3000** and pick a cat.

Or run them separately:

```bash
pnpm api:dev                # API only,  http://localhost:3001
pnpm web:dev                # web only,  http://localhost:3000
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

## Every error looks the same

```json
{
  "code": "INSUFFICIENT_FUNDS",
  "message": "Not enough treats.",
  "requestId": "req_8f3a2c1d4e5b6a70"
}
```

Three fields, three jobs, kept separate on purpose:

| Field       | For      | Changes?                                             |
| ----------- | -------- | ---------------------------------------------------- |
| `code`      | programs | **never** - an app on someone's phone branches on it |
| `message`   | humans   | freely - reword or translate it any time             |
| `requestId` | support  | per request                                          |

The usual mistake is having only `message`, which forces clients to write
`if (error.message === 'Not enough treats')` - and then a wording change on our
side silently breaks their app.

### Why `INSUFFICIENT_FUNDS` is a 409

- **400** says "your request is malformed". It is not.
- **500** says "we broke". We did not - we worked correctly and said no.
- **409** says "this conflicts with the current state". Exactly right, and it
  carries the right hint: the same request later could succeed.

### Nothing internal ever leaks

A 500 says `"Something went wrong on our side."` and nothing else. Stack
traces, SQL, table names and constraint names go to the logs - where we can
read them and a stranger cannot. A leaked SQL error hands an attacker your
schema for free.

**A CHECK violation is a 500, not a 400.** If `ck_accounts_balance_not_negative`
ever fires, the client did nothing wrong - our service let through a transfer it
should have refused, and the database caught a bug we did not. A 400 would hide
our own failure behind the caller's name and keep it out of our error alerts.

## Request ids

Every request gets an id. It goes on every log line, into the `X-Request-Id`
response header, and into the body of every error. A cat quotes it to support,
and support pulls the whole story with one filter.

An id the caller sends is **kept**, so one click can be followed from browser to
database as a single story - but only if it is printable, space-free and under
128 characters. A request id is written into log files word for word, so a
header containing a newline could forge log lines. That one is
[log injection](https://owasp.org/www-community/attacks/Log_Injection), and it
is a real technique for burying a real event inside noise.

## Reading the logs

```bash
pnpm api:dev                          # colourful lines while developing
LOG_FORMAT=json pnpm api:dev          # one JSON object per line
```

```
[22:41:06.142] WARN: [web_click_00042] GET /v1/nope failed: ROUTE_NOT_FOUND
```

```json
{
  "level": 40,
  "requestId": "web_click_00042",
  "req": { "method": "GET", "url": "/v1/nope" },
  "statusCode": 404,
  "errorCode": "ROUTE_NOT_FOUND",
  "msg": "GET /v1/nope failed: ROUTE_NOT_FOUND"
}
```

Chase one request, or answer a question:

```bash
docker compose logs api | jq -c 'select(.requestId == "req_8f3a2c1d4e5b6a70")'
docker compose logs api | jq -c 'select(.statusCode >= 400) | {requestId, errorCode}'
```

That second one is the payoff. On plain text logs it is a person and twenty
minutes. On JSON it is one line - and it is the same shape Datadog, Loki and
CloudWatch expect, so it moves to a real log platform with no code changes.

Three deliberate choices in there:

- **`/healthz` produces no request logs.** It runs every few seconds forever and
  would drown everything worth reading.
- **Stack traces on 5xx only.** Attaching a stack to a routine 404 wrote about
  2 KB per line. Dropping it made the lines 8x smaller.
- **4xx logs at `warn`, 5xx at `error`.** Otherwise an alert on "error count" is
  useless, because a hundred cats mistyping an amount looks like an outage.

## Signing in

Send `X-Cat-Id: <uuid>`. That is **not authentication** - anyone who knows a
cat's id can act as that cat. There is no secret, so there is nothing to verify.
It is a demo login screen.

It is written as a real Nest guard on purpose: swapping it for a verified JWT
means changing what happens inside `canActivate` and nothing else.

An unknown cat id gets the same 401 and the same wording as a malformed one. A
404 "no such cat" would turn the endpoint into a lookup service - send a UUID,
learn whether that customer exists.

## The API so far

All business endpoints live under `/v1` and need `X-Cat-Id`.

| Endpoint                                 | What it gives you                                        |
| ---------------------------------------- | -------------------------------------------------------- |
| `GET /healthz`                           | 200 if the database answered, 503 if not. Not versioned. |
| `GET /v1/cats`                           | Who you can send treats to. Never includes `@treasury`.  |
| `GET /v1/me/account`                     | Your balance, in crumbs.                                 |
| `GET /v1/me/transactions?limit=&cursor=` | Your history, newest first.                              |
| `GET /v1/transfers/:id`                  | One receipt, with both sides of the double entry.        |

Note there is **no `accountId` parameter** anywhere. The account comes from the
signed-in cat, so there is no version of these endpoints where changing a
number in a URL reads somebody else's statement. A parameter you never accept
is a check you can never forget.

`GET /v1/transfers/:id` answers **404, not 403**, to a cat who was not involved.
A 403 would confirm the transfer exists - exactly what someone guessing ids
wants to learn - and would leak that two particular cats did business.

## How a transfer runs

Everything happens inside **one** database transaction. Either all of it lands
or none of it does - there is no state of the world where money left one wallet
and never arrived in the other.

```
BEGIN (READ COMMITTED)
  SET LOCAL lock_timeout = '3s'
  1. resolve both account ids      two indexed lookups
  2. SELECT ... WHERE id = ANY($1) ORDER BY a.id FOR UPDATE OF a
  3. ask the rules (pure, from phase 3)
  4. INSERT INTO transfers
  5. UPDATE both balances, RETURNING the new values
  6. INSERT both ledger entries, in one statement
COMMIT              <- we answer the caller only after this returns
```

We reply **after** the commit. Telling a cat "sent" before the commit returns
would sometimes be a lie, and "sometimes a lie" is not a property money software
may have.

### The lock, and why it is ordered

`READ COMMITTED` lets two transactions read the same balance at the same moment.
That is the **lost update** bug:

```
Whiskers has 1000.
A reads 1000.            B reads 1000.
A: "600 <= 1000, fine."  B: "600 <= 1000, fine."
A writes 400.            B writes 400.
1200 treats left an account that held 1000.
```

`FOR UPDATE` makes the second transaction wait at the door. When it gets in, it
reads the real 400 and correctly refuses.

`ORDER BY a.id` is the other half, and it is not decoration. Without it, two
transfers in opposite directions wait on each other forever. That is not
theoretical - two psql sessions locking in request order produce this every
time:

```
ERROR:  deadlock detected
DETAIL: Process 10714 waits for ShareLock on transaction 1182; blocked by 10715.
        Process 10715 waits for ShareLock on transaction 1181; blocked by 10714.
```

With the ordering, every transaction takes locks in the same global order, so no
cycle can form. The plan shows the mechanism:

```
 LockRows                                        <- locks taken here...
   ->  Index Scan using accounts_pkey            <- ...in primary-key order
```

**Measured: 200 transfers running in both directions at once produced 0
deadlocks.**

### Two queries, not one

The obvious single query is a trap:

```sql
WHERE a.currency = $1 AND (a.cat_id = $2 OR c.handle = $3)
```

The `OR` spans two tables, so Postgres can use neither index. On 50,004
accounts:

```
Seq Scan on accounts  (actual rows=50005)
Rows Removed by Join Filter: 50003
Buffers: shared hit=1091
```

A full table scan on **every single transfer**, to find two rows. Resolving the
ids first with two plain index lookups, then locking by primary key, costs
**24 buffers instead of 1091** - 45x less work on the hottest path in the system.

### A rule that is checked, not assumed

The pure rules predict both new balances. After the `UPDATE ... RETURNING`, the
service compares the real numbers with the predicted ones and rolls the whole
thing back if they differ. If the database disagrees, the lock did not hold -
and everything downstream, including `balance_after` on the ledger, is a lie.

## The four screens

| Screen | What it is for |
|---|---|
| `/` | Pick your cat. A demo sign-in, and it says so on the page. |
| `/wallet` | Your balance and what has happened to it. |
| `/send` | Send treats. |
| `/transfers/[id]` | The receipt — **both ledger entries, side by side**. |

The receipt screen exists to make double-entry visible rather than merely
claimed:

```
The ledger entries
Every completed transfer writes exactly two: one out, one in, the same amount.

  DIRECTION          AMOUNT      BALANCE AFTER
  DEBIT              -12.34             487.66
  CREDIT             +12.34             262.34
```

### The idempotency key is created when the form opens

Not when the button is pressed. This is the single most important line of
frontend code in the project:

```ts
// The initialiser runs once, on mount.
const [key, setKey] = useState(() => crypto.randomUUID())
```

If the key were minted per click, a cat who double-taps sends **two different
keys**, the server sees two different requests, and the whole mechanism becomes
decoration. The server would be perfect and the money would still go twice.

The key changes only after a payment finishes, because the next payment is a new
attempt. A **refused** payment keeps its key — retrying it is still the same
attempt and should get the same answer.

Proven by double-clicking Send in a real browser:

```
key on screen: 0fe6501c-1446-4561-b4ce-0013fe92fc92
button disabled before click: false     <- not relying on the disabled state
(two clicks, back to back)

 transfers | total_moved
         1 |        1234
```

The button *is* disabled while a request is in flight, but that is a courtesy,
not the protection. The key is the protection.

### No optimistic updates on money

There is no `onMutate` adding the transfer to the list before the server agrees
to it. Optimistic updates are lovely for a "like" button; on money they are a
lie with a rollback attached. The screen says sent, the request fails, the
number jumps backwards — and a cat who saw "sent" and closed the app never
learns it did not happen.

Nothing changes on screen until the server has committed and said so.

### Amounts are parsed with the shared money code

```ts
const result = parseTreats(amountText)   // never parseFloat, never Number(x) * 100
```

Same function the API tests use, from the same package. One implementation of
that maths in the whole system.

### One click, traced end to end

The browser mints its own request id and sends it. The API keeps it rather than
making its own, so one click is a single story from the browser to the database.

On screen, when something fails:

```
Not enough treats.
INSUFFICIENT_FUNDS
Quote this to support: web_dee8400427ec466f96486f480a59e32b
```

In the server log, the same id:

```json
{"requestId":"web_dee8400427ec466f96486f480a59e32b","statusCode":409,
 "errorCode":"INSUFFICIENT_FUNDS","msg":"POST /v1/transfers failed: INSUFFICIENT_FUNDS"}
{"requestId":"web_dee8400427ec466f96486f480a59e32b","responseTime":15,"msg":"request completed"}
```

## Checking the books

```bash
pnpm db:reconcile
```

```
  MeowPay reconciliation
  ------------------------------------------------------------------------
  PASS  balance matches the ledger
  PASS  the books balance
  PASS  every completed transfer has two legs
  PASS  no failed transfer moved money
  PASS  legs match their transfer
  PASS  the running balance is honest
  PASS  no customer is overdrawn
  PASS  only the issuer is negative
  PASS  every idempotency key points at a real answer
  ------------------------------------------------------------------------
  cats: 5   accounts: 5   transfers: 31   ledger_entries: 62   idempotency_keys: 0

  All 9 checks passed. The books are sound.
```

Nine rules that must be true about MeowPay's money no matter what happened
before. Each is a query that returns the rows that are **wrong**, so an empty
result is a pass - and a failure says which account, which transfer, and by how
much, rather than just "something is broken".

It exits non-zero on failure, so it drops into CI or a nightly job with no extra
code. It exists as a command, not only as a test, so a reviewer can run it
against a database we have never seen - after clicking around the web app, after
a crash, after anything.

Banks do this nightly and call it reconciliation.

### Two of these deserve a closer look

**"the running balance is honest"** replays the entire ledger with a window
function and checks every stamped `balance_after` against it. If those ever
disagree, every statement line is wrong and no single transaction can be audited
without replaying all of history.

**"only the issuer is negative"** checks that the treasury's negative balance is
exactly the treats everyone else holds. That number _is_ the money in the world;
if it drifts, treats exist that nobody issued.

### The checks have been shown to catch things

A reconciliation query that can never fail is worse than none - it is a green
light that means nothing. So there are eight tests that deliberately corrupt the
database and assert the right check fires. One tampered ledger row lights up
four of them:

```
  FAIL  balance matches the ledger
  FAIL  the books balance
  FAIL  legs match their transfer
  FAIL  the running balance is honest
```

One of those corruption attempts is instructive: trying to insert a second
CREDIT for a transfer that already had one was **blocked by the schema**
(`uq_ledger_one_entry_per_direction`) before it could break anything. The
database refused to let us plant the fault.

## Retrying never pays twice

A cat taps Send. The money moves. The reply is lost in a tunnel. The phone
shows an error. The cat taps Send again.

Without a key that is two transfers. So `POST /v1/transfers` **requires** an
`Idempotency-Key` header - required, not optional, because optional would mean
the safe path is the one a client has to remember to opt into.

| Situation                       | What happens                                 |
| ------------------------------- | -------------------------------------------- |
| New key                         | Do the work. Store the answer.               |
| Same key, same request          | Return the **stored** answer. Move no money. |
| Same key, **different** request | `409 IDEMPOTENCY_KEY_CONFLICT`               |

A replay is byte-for-byte the original answer, with the original status, plus
one header: `Idempotent-Replay: true`.

### The stored hash is what makes the third row possible

Each key is stored with a SHA-256 of the request. Without it, a client that
reuses a key for a genuinely different payment gets the first payment's receipt
and believes the second one happened.

The hash is of the **normalised** request, not the raw bytes, so these two count
as the same request - because they are:

```json
{ "toHandle": "@mittens", "amountMinor": 100 }
{ "amountMinor": 100, "toHandle": "@mittens", "currency": "TREAT" }
```

Keys are scoped per cat - `PRIMARY KEY (cat_id, key)` - so one customer picking
`"1"` cannot collide with another customer's `"1"`.

### The key is saved inside the money transaction

Not before it, not after it. If the commit fails, the key is not saved either,
so a retry does real work rather than replaying an answer to something that
never happened.

### Refusals are remembered too

This is the part most implementations skip.

When a transfer is refused, the whole transaction rolls back - including
anything we tried to record about it. So the refusal is written afterwards, in a
second transaction: a `FAILED` transfer row with **zero** ledger entries, and
the key with the refusal as its answer.

That means:

```
send 900.00, have 500.00   -> 409 INSUFFICIENT_FUNDS
retry, same key            -> 409 INSUFFICIENT_FUNDS
money arrives (now 750.00)
retry, same key            -> 409 INSUFFICIENT_FUNDS     <- still
```

Without the stored refusal, that last retry would quietly succeed - and a cat
who saw "not enough treats" and gave up would find the money gone later.
**"Same key, same answer" has to hold for no as well as for yes.**

A replayed refusal is re-thrown through the normal exception filter, so it is
identical in shape to a fresh one and carries the request id of the request
reading it now - which is the one support will search for.

### Two of the same request at the same instant

Ten identical requests, one key, all in flight together, all past the "have I
seen this?" check before any of them commits:

```
  statuses      : {201: 10}
  distinct ids  : 1
  did the work  : 1
  replayed      : 9
```

One transfer row, two ledger entries, money moved once. The nine that lost the
race hit `PRIMARY KEY (cat_id, key)`, rolled back, and read the winner's answer.

### Keys expire; transfers do not

```sql
DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours';
```

24 hours is Stripe's window. That difference in lifetime is the main reason
this is its own table rather than a column on `transfers` - here we can delete
freely, and there we must never delete at all.

## Proof it holds under load

Six waves of fifteen concurrent requests, from a seeded generator so the inputs
repeat exactly - a deliberate mix of affordable transfers, amounts nobody can
afford, and retries of requests already in flight:

```
  6 waves x 15 concurrent requests = 90 sent
     64  completed
     21  INSUFFICIENT_FUNDS
      3  IDEMPOTENCY_KEY_CONFLICT
      2  replayed
```

All nine invariants are checked **after every wave**, not only at the end, so a
failure names the wave that caused it.

The exact counts drift a little between runs even with a fixed seed, because the
order in which concurrent requests reach the database is genuine concurrency,
not something a seed controls. That is the point: the assertions are ranges and
invariants, never exact tallies. A test that demanded "exactly 64 completed"
would be testing the scheduler.

### And the twenty-cats test

```
Whiskers has 500.00 treats. 20 transfers of 41.66 at the same instant.
Only 12 can possibly succeed (12 x 41.66 = 499.92).

  HTTP 201: 12
  HTTP 409: 8
  refusal codes: {'INSUFFICIENT_FUNDS': 8}

  handle   | cached | from_ledger | result
 @whiskers |      8 |           8 | match
 @luna     |  49992 |       49992 | match
```

### The ledger really is append-only

Not a claim in a migration file - a fact checked from application code:

```
✓ refuses an UPDATE
✓ refuses a DELETE
✓ refuses a TRUNCATE, which skips row triggers
✓ says what to do instead
```

## History reads from the ledger, not from transfers

The obvious query is over `transfers`:

```sql
WHERE source_account_id = $1 OR destination_account_id = $1
```

An `OR` across two columns cannot use one index well, so Postgres scans the
table or stitches two index scans together and sorts. Then the application has
to work out, per row, whether this cat was the sender or the receiver, and flip
the sign.

The ledger already answers that. One row per account per movement, with the
direction and the balance stamped on it. So the query is a single equality on
`account_id` ordered by `id` - exactly `ix_ledger_entries_account_id_desc`.
Measured on 100,000 rows:

```
 Limit
   ->  Nested Loop
         ->  Index Scan using ix_ledger_entries_account_id_desc
               Index Cond: (account_id = '...')
               Buffers: shared hit=4
```

**No Sort node.** Four buffer reads to find the page. That is double-entry
paying for itself somewhere other than correctness.

## Paging by cursor, not by offset

`?cursor=<id of the last row you saw>` rather than `?page=3`.

**Offsets get slow.** `OFFSET 100` makes Postgres walk and discard 100 rows
before returning anything. Measured, same query, same depth:

|        | rows read to return 21 |
| ------ | ---------------------- |
| cursor | **21**                 |
| offset | **121**                |

At page 500 that is 10,021 rows read to show 21.

**Offsets are also wrong under writes.** Between loading page 1 and page 2, new
transfers arrive and shift everything down. Measured, with 5 transfers arriving
mid-paging:

```
CURSOR  page1 and page2 share 0 rows  -> correct
OFFSET  page1 and page2 share 5 rows  -> 5 shown twice, 5 skipped entirely
```

On a bank statement that is not a cosmetic bug.

This works because **UUID v7 climbs with time**, so `id < cursor` means "older
than". With random v4 ids it would be meaningless and we would need a second
index on `created_at`.

## Layout

```
apps/
  web/             Next.js app - the four screens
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
      me/            GET /v1/me/account, /v1/me/transactions
    test/
      support/       boots the real app against the real database
packages/
  shared/            money maths + limits, used by the API and the web app
docker-compose.yml
.env.example
```

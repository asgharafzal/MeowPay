# Decisions and trade-offs

Every choice below has a cost. Where I measured something, the numbers are real
and were produced by the commands in this repository.

---

## 1. Money is a whole number of crumbs

**1 treat = 100 crumbs**, exactly like 1 rupee = 100 paisa. Balances and amounts
are `BIGINT` counts of crumbs. There is no decimal anywhere in the database, the
API, or the frontend state.

Decimals in a computer are not exact. `0.1 + 0.2` is `0.30000000000000004` in
every mainstream language, and a balance check built on that can refuse a cat
who has exactly enough.

This is not a rare edge case. Of the 100,000 amounts from `0.01` to `1000.00`,
**9,175 of them** come out wrong if you turn text into crumbs the obvious way:

```js
Number('0.07') * 100 //  7.000000000000001
Number('0.29') * 100 // 28.999999999999996
Number('0.55') * 100 // 55.00000000000001
```

Roughly one in eleven. `Math.round` would paper over those, but rounding is a
decision and every decision is a place to be wrong — compare
`(1.005).toFixed(2)`, which gives `"1.00"` rather than `"1.01"`.

So `parseTreats` splits the string on the dot and does whole-number arithmetic
on the two halves. **The value never passes through a float at all.** There is a
test that runs all 100,000 amounts and asserts ours is exact for every one.

**Trade-off.** Every display needs a formatting call, and `BIGINT` comes back
from the driver as a _string_ — which silently turns `balance + amount` into
string concatenation. One transformer handles that conversion in one place, and
throws rather than round if a value ever exceeds what JavaScript counts exactly.

**Rejected: `NUMERIC`.** It is exact inside Postgres, but the number does not
stay in Postgres. It crosses the driver, JavaScript, JSON, React and
`parseFloat`, and somewhere on that trip it usually becomes a float. A `BIGINT`
is an integer at every hop.

---

## 2. Double-entry, append-only

Every completed transfer writes exactly two ledger rows: one `DEBIT`, one
`CREDIT`, same amount. Nothing is ever updated or deleted — a mistake is fixed
by writing a new, opposite pair, like a real accounting book.

The database enforces the shape, rather than the application remembering to:

```sql
CONSTRAINT uq_ledger_one_entry_per_direction UNIQUE (transfer_id, direction)
```

Two debits for one transfer — the classic "money from nothing" bug — is not a
mistake we have to avoid. It is impossible to write.

Append-only is a wall, not a promise:

```sql
CREATE TRIGGER trg_ledger_entries_no_update  BEFORE UPDATE   ON ledger_entries …
CREATE TRIGGER trg_ledger_entries_no_delete  BEFORE DELETE   ON ledger_entries …
CREATE TRIGGER trg_ledger_entries_no_truncate BEFORE TRUNCATE ON ledger_entries …
```

`TRUNCATE` needs its own statement-level trigger because it removes rows without
looking at them, so row triggers never fire. Without it, the whole ledger could
be erased by one word.

**Trade-off.** Every read of "what happened to my wallet" goes through the
ledger rather than a simpler transactions table, and the test suite needs a
deliberate escape hatch (`session_replication_role = 'replica'`) to reset
between runs. Having to write that out loud is a feature: nobody clears the
ledger by accident.

---

## 3. Where the money comes from

The easy way to seed a payments app is `UPDATE accounts SET balance = 50000`.
It is also wrong: in double-entry every credit needs a matching debit, and a
balance that appeared from nowhere has no matching debit. The reconciliation
check would then be comparing a number against a ledger that never explains it —
**a test that passes while proving nothing**.

So there is one `ISSUER` account, `@treasury`, and every opening balance is a
real transfer out of it. After seeding it sits at **−850.00 treats**, which is
exactly what "850.00 treats exist in this system" looks like.

The overdraft rule is written so only the issuer may go negative:

```sql
CHECK (kind = 'ISSUER' OR balance_minor >= 0)
```

and a partial unique index allows exactly one issuer per currency.

**Trade-off.** One extra column, one extra seeded cat, and the transfer rules
must refuse transfers to or from the issuer — otherwise anyone could mint
treats. Worth it, because the reconciliation check now means something.

---

## 4. Atomicity and locking

Everything happens inside one transaction. We answer the caller **after** the
commit returns — telling a cat "sent" beforehand would sometimes be a lie, and
"sometimes a lie" is not a property money software may have.

```
BEGIN (READ COMMITTED)
  SET LOCAL lock_timeout = '3s'
  1. resolve both account ids           two indexed lookups
  2. SELECT … WHERE id = ANY($1) ORDER BY a.id FOR UPDATE OF a
  3. ask the rules (pure functions)
  4. INSERT INTO transfers
  5. UPDATE both balances, RETURNING the new values
  6. INSERT both ledger entries, in one statement
COMMIT
```

### Why the lock

`READ COMMITTED` lets two transactions read the same balance at the same moment.
That is the **lost update** bug: both read 1000, both decide 600 is affordable,
both write 400, and 1200 has left an account that held 1000.

**Measured:** 20 simultaneous transfers of 41.66 from an account holding 500.00.
Exactly 12 succeeded, 8 were refused, and the sender ended on exactly 8 crumbs.

### Why `ORDER BY`

Without it, two transfers in opposite directions deadlock. This is not
theoretical — two psql sessions locking in request order produce it every time:

```
ERROR:  deadlock detected
DETAIL: Process 10714 waits for ShareLock on transaction 1182; blocked by 10715.
        Process 10715 waits for ShareLock on transaction 1181; blocked by 10714.
```

The identical pair **with** `ORDER BY id`: both committed fine. And through the
API, **200 transfers alternating direction, all at once → 0 deadlocks.**

The plan shows the mechanism — locks are taken above the ordered scan:

```
 LockRows
   ->  Index Scan using accounts_pkey on accounts a
```

### Why two queries and not one

The obvious single query is a trap:

```sql
WHERE a.currency = $1 AND (a.cat_id = $2 OR c.handle = $3)
```

The `OR` spans two tables, so Postgres can use neither index. Measured on 50,004
accounts:

```
Seq Scan on accounts  (actual rows=50005)
Rows Removed by Join Filter: 50003
Buffers: shared hit=1091
```

A full table scan **on every transfer**, to find two rows. Resolving the ids
first with plain index lookups, then locking by primary key: **24 buffers
instead of 1091** — 45× less work on the hottest path in the system.

### `SET LOCAL lock_timeout = '3s'`

Without it, a transfer blocked behind a stuck transaction waits forever, holding
a web worker and a connection. A handful of those and one slow transaction
becomes an outage.

**Trade-off:** under enough contention some requests are told "busy" (503)
rather than served. The load test provokes this deliberately. Shedding load is a
better failure than falling over, and the invariants prove no money moves for
the requests that are turned away.

### Pessimistic, not optimistic

A `version` column with a retry loop would also be correct, and would be better
if contention were rare and reads dominated. Here the contended rows are
_exactly_ the two rows every transfer needs, so an optimistic scheme would spend
its life retrying. Pessimistic locking is one line of SQL and no retry logic.

---

## 5. Idempotency

`POST /v1/transfers` **requires** an `Idempotency-Key`. Required, not optional —
optional would mean the safe path is the one a client has to remember to opt
into.

| Situation                   | What happens                                 |
| --------------------------- | -------------------------------------------- |
| New key                     | Do the work. Store the answer.               |
| Same key, same request      | Return the **stored** answer. Move no money. |
| Same key, different request | `409 IDEMPOTENCY_KEY_CONFLICT`               |

The key is saved **inside the money transaction**. If the commit fails, the key
is not saved either, so a retry does real work rather than replaying an answer
to something that never happened.

The key is checked **before** the work, not only via the unique constraint at the
end. Relying on the constraint alone has a real hole: a retry arriving after the
sender has spent the rest of their balance would fail with `INSUFFICIENT_FUNDS`
on the way to that constraint — a refusal for a transfer that had already
succeeded.

**Measured:** ten identical requests, one key, all in flight together →
`{201: 10}`, one distinct transfer id, 1 did the work, 9 replayed.

### Refusals are remembered too

When a transfer is refused the whole transaction rolls back, taking any record
of itself with it. So the refusal is written afterwards, in a second
transaction: a `FAILED` transfer row with **zero** ledger entries, plus the key
with the refusal as its answer.

```
send 900.00, have 500.00   -> 409 INSUFFICIENT_FUNDS
retry, same key            -> 409 INSUFFICIENT_FUNDS
money arrives (now 750.00)
retry, same key            -> 409 INSUFFICIENT_FUNDS     <- still
```

Without this the last retry would quietly succeed, and a cat who saw "not enough
treats" and gave up would find the money gone later. **"Same key, same answer"
has to hold for no as well as for yes.**

### The hash is of the normalised request

These two mean the same thing and hash the same, because they _are_ one request
typed two ways:

```json
{ "toHandle": "@mittens", "amountMinor": 100 }
{ "amountMinor": 100, "toHandle": "@mittens", "currency": "TREAT" }
```

Hashing raw bytes would refuse a perfectly valid retry. Hashing the normalised
form still catches a different payee or a different amount.

**Trade-off.** Losing a race means doing the work and rolling it back. That is
wasted effort in a genuine race, which is rare. The alternative — claiming the
key in a separate transaction first — needs an "in progress" state and its own
failure modes.

### The key is created when the send form opens

Not when the button is pressed. This is the single most important line of
frontend code:

```ts
const [key, setKey] = useState(() => crypto.randomUUID())
```

If the key were minted per click, a double-tap sends two different keys, the
server sees two different requests, and the whole mechanism is decoration.

**Measured:** clicking Send twice back-to-back in a real browser → 1 transfer.

---

## 6. Separate `idempotency_keys` table

Not a column on `transfers`, because:

- It stores HTTP facts — a body hash, a status code, a response body — which are
  not facts about money.
- **Keys expire after 24 hours; transfers are kept forever.** We `DELETE` from
  one freely and must never `DELETE` from the other.
- A failed request has no transfer row to hang a key on — and recording
  refusals is exactly what makes "same key, same answer" true.
- `PRIMARY KEY (cat_id, key)` scopes keys per cat, so one customer picking `"1"`
  cannot collide with another's, and doubles as the race guard.

---

## 7. Reads come from the ledger

The obvious history query is over `transfers`:

```sql
WHERE source_account_id = $1 OR destination_account_id = $1
```

An `OR` across two columns cannot use one index well, and the application then
has to work out per row whether this cat sent or received and flip the sign.

The ledger already answers that: one row per account per movement, with the
direction and balance stamped on it. Measured on 100,000 rows:

```
 Index Scan using ix_ledger_entries_account_id_desc
   Buffers: shared hit=4
```

**No `Sort` node.** Four buffer reads. Double-entry paying for itself somewhere
other than correctness.

### Cursor paging, not offsets

`?cursor=<id of the last row you saw>`.

**Offsets are slow.** Same query, same depth: cursor reads **21 rows**, offset
reads **121** and discards 100. At page 500 that is 10,021 rows to return 21.

**Offsets are also wrong under writes.** With 5 transfers arriving between
pages:

```
CURSOR  page1 and page2 share 0 rows  -> correct
OFFSET  page1 and page2 share 5 rows  -> 5 shown twice, 5 skipped entirely
```

On a bank statement that is not a cosmetic bug.

This works because **UUID v7 climbs with time**, so `id < cursor` means "older
than". With random v4 ids it would be meaningless.

**Trade-off.** The cursor is a raw row id rather than an opaque token, so
clients could in principle depend on its shape. A public API would base64 it;
here, being able to read a cursor in a log line is worth more.

---

## 8. UUID v7 everywhere

Postgres 18 has `uuidv7()` built in — no extension.

A v4 id is fully random, so index inserts scatter across pages and the tree
splits constantly. A v7 id starts with a timestamp, so inserts land at the right
edge of the B-tree. It also makes `ORDER BY id DESC` mean "newest first", which
is what makes cursor paging cheap without a second index on `created_at`.

**Trade-off.** A v7 id leaks its creation time. For a payments ledger that is
not sensitive; for something like password reset tokens it would be.

---

## 9. The error contract

```json
{ "code": "INSUFFICIENT_FUNDS", "message": "Not enough treats.", "requestId": "req_8f3a…" }
```

`code` never changes once shipped — an app on someone's phone branches on it.
`message` is free to change or be translated. `requestId` is what a customer
quotes to support.

The usual mistake is having only `message`, which forces clients to write
`if (error.message === 'Not enough treats')`, and then a wording change silently
breaks their app.

**`INSUFFICIENT_FUNDS` is a 409**, not a 400 (the request is fine) and not a 500
(we worked correctly and said no). 409 means "this conflicts with the current
state", which carries the right hint: the same request later could succeed.
Stripe uses 402 for declines, which is also defensible — that is about a payment
method, this is about a balance at a moment in time.

**A `CHECK` violation is a 500, not a 400.** If `ck_accounts_balance_not_negative`
ever fires, the client did nothing wrong — our service let through a transfer it
should have refused. A 400 would hide our bug behind the caller's name and keep
it out of our own alerts.

**Nothing internal leaks.** A 500 says "something went wrong on our side" and
nothing else. Stack traces, SQL, table and constraint names go to the logs. A
leaked SQL error hands an attacker your schema for free.

---

## 10. Reconciliation as a first-class thing

Nine rules that must be true about the money, as a command a reviewer can run:

```bash
pnpm db:reconcile     # non-zero exit if anything is wrong
```

One implementation, used by both the test suite and the CLI, so a check can
never pass in tests and be missing from the command.

Two worth pointing at: **"the running balance is honest"** replays the whole
ledger with a window function and checks every stamped `balance_after` against
it. **"only the issuer is negative"** checks the treasury's negative balance
equals exactly what everyone else holds — that number _is_ the money in the
world.

### The checks have been shown to catch things

A reconciliation query that can never fail is worse than none — it is a green
light that means nothing. Eight tests deliberately corrupt the database and
assert the right check fires. One tampered ledger row lights up four:

```
FAIL  balance matches the ledger
FAIL  the books balance
FAIL  legs match their transfer
FAIL  the running balance is honest
```

One corruption attempt could not be planted at all: inserting a second `CREDIT`
for a transfer that already had one was **blocked by the schema**, even with
triggers disabled.

---

## 11. Choices about the code itself

**TypeORM, not Prisma.** The interesting part here is the SQL — row locks, lock
ordering, a hand-written migration. TypeORM stays out of the way when I need
raw control. _Trade-off:_ less type inference and some sharp edges (see below).

**Repositories for simple reads, the transactional `EntityManager` with explicit
SQL for the money path.** No custom repository abstraction — we are not swapping
databases, and it would hide the locking the whole design rests on. Inside a
transaction, every query goes through the transactional `manager`; an injected
repository has its own connection and its write would survive a rollback.

**Rules as pure functions.** `decideTransfer()` has no database, no clock, no
randomness — 100% branch coverage in milliseconds. It cannot stop two transfers
racing, and does not try; that is the caller's job with a row lock. Keeping the
two apart is what lets each be simple.

**zod, not class-validator.** Already used for environment settings, so it is
one validation library rather than two, and its errors map straight into our
error shape.

**No `bufferLogs: true`.** It is in every NestJS tutorial and it means a
start-up crash prints _nothing_, because the buffer never flushes. A few
start-up lines in Nest's own format is a cheap price for always knowing why a
container died.

---

## 12. TypeORM traps this project hit

Worth writing down, because each one silently produced wrong data before it
produced an error:

| Trap                             | What happened                                                                                                                                                                                                               |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RETURNING` shapes differ        | `INSERT` gives `[row]`; `UPDATE`/`DELETE` give `[[row], count]`. Destructuring an UPDATE like an INSERT yields the inner _array_, so `row.balance_minor` is `undefined` — and `undefined` in a money column becomes `NULL`. |
| `bigint` arrives as a string     | `balance + amount` becomes string concatenation. No warning.                                                                                                                                                                |
| `autoLoadEntities`               | Only loads entities some module registered, so the entity list becomes a side effect of which features are wired up. The app died with `Entity metadata for Cat#accounts was not found`.                                    |
| `nest build` + incremental cache | `nest build` deletes `dist/`, but TypeScript's cache lived outside it and still claimed those files were built — so a "successful" build produced a `dist/` with a file missing.                                            |

---

## 13. Things that went wrong while building

Included because the brief asks for reasoning, and the debugging is part of it.

**A false claim my own test caught.** I wrote in a comment that
`Number('12.34') * 100` gives `1233.999…`. The test failed: it gives exactly
`1234`. Measuring properly produced a much stronger fact — 9,175 of 100,000
amounts are wrong that way.

**Deadlocks that were not about the database.** The concurrency test failed
repeatedly with `deadlock detected`. The actual cause was `supertest`:
`request(server)` starts the HTTP server when it is not listening and _closes it
again_ when that request finishes, so the first of twenty concurrent requests to
finish tore the socket down under the other nineteen. The clients died; the
handlers kept running; transfers were still committing while the next test wiped
the database. Fix: `app.listen(0)` once, so supertest never manages the listener.

**The same lock-ordering mistake, in my own test helper.** Chasing that revealed
`resetDatabase` doing `ALTER TABLE … DISABLE TRIGGER` (an `ACCESS EXCLUSIVE`
lock on one table) and _then_ asking `TRUNCATE` for four more — holding a partial
lock set while reaching for the rest. Exactly what the transfer path is built to
avoid. Replaced with `session_replication_role = 'replica'`, which takes no
table lock at all.

**An `EXPLAIN` on toy data proves nothing.** My first index test ran on 61 rows
and showed a `Sort`, seeming to contradict the design. On 100,000 rows across
realistic accounts the planner chose the index and the sort disappeared.

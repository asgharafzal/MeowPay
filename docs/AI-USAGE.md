# How AI was used

The brief asks to use whatever I actually use, and to show how. So: this project
was built with **Claude Code (Opus)** in the terminal, across a single long
session. Not as autocomplete — as a working partner I directed, argued with, and
checked.

This document is what that actually looked like, including the parts where it
was wrong.

---

## The shape of the work

I did not ask for "a payments app" and take what came back. The session was
structured in three stages.

**1. Plan before code.** I asked for a development plan first — stack, schema,
the execution sequence for a transfer, the test list — and reviewed it before a
line was written. I pushed back and asked for the reasoning behind specific
choices until I could defend each one myself:

- why a `handle` column when there is already a UUID
- what `UNIQUE (cat_id, currency)` actually stops
- why `idempotency_keys` is a separate table and not a column on `transfers`
- why store the smallest unit rather than rupees
- repositories or the repository pattern

**2. Ten phases, one at a time.** The work was cut into ten stages, each ending
in a report of what changed, what was verified, and what broke. **I committed
each phase myself** after reading that report. Nothing was committed that I had
not looked at.

That is why the history reads as ten commits rather than one, and why each one
is green on its own.

**3. Evidence, not assertions.** Every phase had to end with output from a real
run against a real Postgres — query plans, test results, reconciliation reports —
not a claim that something worked. Several sections of
[DECISIONS.md](DECISIONS.md) are numbers produced that way.

---

## What AI was good at

- **Breadth of recall.** SQLSTATE codes, the `TRUNCATE`-skips-row-triggers
  detail, `session_replication_role`, Postgres 18 moving its data directory.
  Things I would have found eventually, found in seconds.
- **Writing the boring parts well.** Migrations, DTOs, test scaffolding — the
  code where care matters and inspiration does not.
- **Explaining until I could defend it.** I have not worked in fintech before.
  A large part of this session was me asking "why" until the answer was mine,
  not borrowed.
- **Being made to prove things.** Asked to demonstrate that lock ordering
  prevents deadlocks, it opened two psql sessions and produced a real
  `deadlock detected` — then showed the same pair committing cleanly with
  `ORDER BY id`.

---

## Where it was wrong, and how that was caught

This is the part worth reading, because it is the part that decides whether AI
help is worth having.

**It stated a plausible falsehood.** A code comment claimed
`Number('12.34') * 100` gives `1233.999…`. It does not — it gives exactly
`1234`. The test written alongside it failed immediately. Measuring properly
produced a far stronger fact: **9,175 of the 100,000 amounts** between `0.01`
and `1000.00` are wrong that way. The wrong version sounded authoritative. Only
running it settled it.

**It wrote a query that was correct and 45× too slow.** The first locking query
used `WHERE a.cat_id = $2 OR c.handle = $3`. Correct, and unusable: the `OR`
spans two tables, so neither index applies. On 50,004 accounts it was a
sequential scan reading 1,091 buffers to find two rows — on the hottest path in
the system. Only visible because the plan was checked at realistic scale.

**It drew the wrong conclusion from a small dataset.** An early `EXPLAIN` on 61
rows showed a `Sort` and appeared to disprove the index design. It did not — the
planner was making a sensible choice for a tiny table. The rule I took from it:
an `EXPLAIN` on toy data tells you nothing.

**It spent a long time debugging the wrong layer.** A concurrency test kept
failing with `deadlock detected`. The database was blamed, the reset helper was
rewritten twice. The actual cause was `supertest` starting and stopping the HTTP
server per request, so concurrent requests killed each other's connections while
the server-side transactions kept running. It took instrumenting the thing
rather than theorising about it.

**It made the same mistake it was warning me about.** While explaining lock
ordering, it wrote a test helper that took an `ACCESS EXCLUSIVE` lock on one
table and then asked for four more — exactly the partial-lock-set problem the
transfer path exists to avoid.

The pattern: **it is very good at what it has read, and unreliable about what it
has not run.** Everything that mattered got run.

---

## What I decided, not the AI

- **The stack.** NestJS + TypeORM + Postgres 18 with UUID v7. It proposed Prisma
  and Postgres 16; I chose TypeORM because I wanted the SQL visible, and
  Postgres 18 for built-in `uuidv7()`.
- **Scope.** Four screens, no more. The brief rewards a small correct slice, and
  the temptation with an AI is to keep adding features because they are cheap to
  generate. Most of my decisions in this project were about what _not_ to build.
- **Ten phases with a commit gate.** Reviewing ten focused diffs is possible.
  Reviewing one enormous diff is not, and an unreviewed diff is not mine.
- **Which explanations were good enough.** If I could not restate a decision in
  my own words, it went back for another pass.

---

## What I would do differently

- **Insist on measurement earlier.** Both real performance findings came from
  checking query plans at realistic scale. That should have been the habit from
  the first query, not the third phase.
- **Instrument sooner when a diagnosis stops making sense.** Two rewrites of the
  reset helper were spent on a database problem that was not a database problem.
  One `pg_stat_activity` query and one console log would have found it
  immediately.
- **Write the invariants first.** The nine reconciliation checks arrived in
  phase 8. Written in phase 2, they would have been a running proof throughout,
  rather than a confirmation at the end.

---

## Verifying it, not trusting it

Because the code was written fast, the checking had to be real:

- **278 tests, no mocks anywhere.** The suite boots the actual application
  against the actual Postgres, because row locks and constraints are the point.
- **`pnpm db:reconcile`** — nine rules about the money, runnable by hand against
  any database.
- **The checks are themselves tested.** Eight tests deliberately corrupt the
  database and assert the right check fires. A reconciliation query that cannot
  fail is a green light that means nothing.
- **Adversarial tests.** 20 simultaneous transfers with money for 12. 200
  transfers in opposite directions. Ten identical requests under one idempotency
  key. A randomised storm with the invariants checked after every wave.

That is the answer to "how do you know the AI-written code is right": you do not
trust it, you make it prove itself, and you build the thing that would catch it
if it were wrong.

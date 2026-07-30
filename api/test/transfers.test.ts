import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "../src/db/client.js";
import { AppError } from "../src/errors.js";
import { executeTransfer } from "../src/services/transfers.js";
import { getBalance, resetDb, type TestCat } from "./helpers.js";

let catsByName: Map<string, TestCat>;

beforeEach(async () => {
  catsByName = await resetDb([
    { name: "Alice", balance: 100 },
    { name: "Bob", balance: 50 },
    { name: "Carol", balance: 0 },
  ]);
});

afterAll(async () => {
  await pool.end();
});

const cat = (name: string) => catsByName.get(name)!;

function transfer(from: string, to: string, amount: number, key: string) {
  return executeTransfer(db, {
    fromCatId: cat(from).catId,
    toCatId: cat(to).catId,
    amount,
    idempotencyKey: key,
  });
}

describe("basic transfer", () => {
  it("moves treats and writes balanced ledger entries", async () => {
    const result = await transfer("Alice", "Bob", 30, "t1");
    expect(result.replayed).toBe(false);
    expect(await getBalance(cat("Alice").catId)).toBe(70);
    expect(await getBalance(cat("Bob").catId)).toBe(80);

    const entries = await db.execute(
      sql`select amount from ledger_entries where transfer_id = ${result.transferId}`,
    );
    const amounts = entries.rows.map((r) => Number(r.amount)).sort((a, b) => a - b);
    expect(amounts).toEqual([-30, 30]);
  });
});

describe("validation", () => {
  it.each([
    ["zero amount", 0, "INVALID_AMOUNT"],
    ["negative amount", -5, "INVALID_AMOUNT"],
    ["fractional amount", 1.5, "INVALID_AMOUNT"],
  ])("rejects %s", async (_label, amount, code) => {
    await expect(transfer("Alice", "Bob", amount, `v-${amount}`)).rejects.toMatchObject({
      code,
    });
    expect(await getBalance(cat("Alice").catId)).toBe(100);
  });

  it("rejects self-transfer", async () => {
    await expect(transfer("Alice", "Alice", 10, "self")).rejects.toMatchObject({
      code: "SELF_TRANSFER",
    });
  });

  it("rejects unknown cat", async () => {
    await expect(
      executeTransfer(db, {
        fromCatId: "00000000-0000-0000-0000-000000000000",
        toCatId: cat("Bob").catId,
        amount: 10,
        idempotencyKey: "ghost",
      }),
    ).rejects.toMatchObject({ code: "CAT_NOT_FOUND" });
  });

  it("rejects insufficient funds and moves nothing", async () => {
    await expect(transfer("Bob", "Alice", 51, "poor")).rejects.toMatchObject({
      code: "INSUFFICIENT_FUNDS",
    });
    expect(await getBalance(cat("Bob").catId)).toBe(50);
    expect(await getBalance(cat("Alice").catId)).toBe(100);
  });
});

describe("idempotency", () => {
  it("replays the same key + payload without moving money twice", async () => {
    const first = await transfer("Alice", "Bob", 25, "same-key");
    const second = await transfer("Alice", "Bob", 25, "same-key");
    expect(second.transferId).toBe(first.transferId);
    expect(second.replayed).toBe(true);
    expect(await getBalance(cat("Alice").catId)).toBe(75); // debited once, not twice
  });

  it("rejects the same key with a different payload", async () => {
    await transfer("Alice", "Bob", 25, "conflict-key");
    await expect(transfer("Alice", "Bob", 26, "conflict-key")).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  it("survives a concurrent race on the same key: exactly one transfer", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => transfer("Alice", "Bob", 10, "race-key")),
    );
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled.length).toBe(5); // all resolve — losers get the stored result
    const ids = new Set(
      fulfilled.map((r) => (r as PromiseFulfilledResult<{ transferId: string }>).value.transferId),
    );
    expect(ids.size).toBe(1); // ...but they are all the SAME transfer
    expect(await getBalance(cat("Alice").catId)).toBe(90); // debited exactly once
  });
});

describe("concurrency — the overdraw proof", () => {
  it("parallel transfers cannot overdraw the sender", async () => {
    // Alice has 100. Fire 10 parallel transfers of 20 (total demand: 200).
    // Row locking must serialize them: exactly 5 succeed, 5 fail, balance lands on 0.
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => transfer("Alice", "Carol", 20, `race-${i}`)),
    );
    const succeeded = results.filter((r) => r.status === "fulfilled").length;
    const failed = results.filter(
      (r) =>
        r.status === "rejected" &&
        (r.reason as AppError).code === "INSUFFICIENT_FUNDS",
    ).length;

    expect(succeeded).toBe(5);
    expect(failed).toBe(5);
    expect(await getBalance(cat("Alice").catId)).toBe(0);
    expect(await getBalance(cat("Carol").catId)).toBe(100);
  });

  it("opposing transfers (A→B and B→A) do not deadlock", async () => {
    const results = await Promise.allSettled([
      ...Array.from({ length: 5 }, (_, i) => transfer("Alice", "Bob", 5, `ab-${i}`)),
      ...Array.from({ length: 5 }, (_, i) => transfer("Bob", "Alice", 5, `ba-${i}`)),
    ]);
    // Deterministic lock ordering means none of these should die with a deadlock error.
    for (const r of results) {
      if (r.status === "rejected") {
        expect((r.reason as AppError).code).toBe("INSUFFICIENT_FUNDS");
      }
    }
    // Net zero movement: 5×5 each way.
    expect(await getBalance(cat("Alice").catId)).toBe(100);
    expect(await getBalance(cat("Bob").catId)).toBe(50);
  });
});

describe("ledger invariant", () => {
  it("cached balances always equal the sum of ledger entries", async () => {
    await transfer("Alice", "Bob", 10, "inv-1");
    await transfer("Bob", "Carol", 40, "inv-2");
    await transfer("Alice", "Carol", 5, "inv-3");
    await transfer("Carol", "Alice", 15, "inv-4");

    // Every account: balance == seed balance + sum(its ledger entries).
    const rows = await db.execute(sql`
      select a.id, a.balance,
             coalesce(sum(le.amount), 0) as ledger_sum
      from accounts a
      left join ledger_entries le on le.account_id = a.id
      group by a.id, a.balance
    `);
    const seedByAccount = new Map(
      [...catsByName.values()].map((c) => [
        c.accountId,
        c.name === "Alice" ? 100 : c.name === "Bob" ? 50 : 0,
      ]),
    );
    for (const row of rows.rows) {
      const seed = seedByAccount.get(row.id as string)!;
      expect(Number(row.balance)).toBe(seed + Number(row.ledger_sum));
    }

    // Every transfer's entries sum to zero (double-entry holds).
    const perTransfer = await db.execute(sql`
      select transfer_id, sum(amount) as total, count(*) as entry_count
      from ledger_entries group by transfer_id
    `);
    expect(perTransfer.rows.length).toBe(4);
    for (const row of perTransfer.rows) {
      expect(Number(row.total)).toBe(0);
      expect(Number(row.entry_count)).toBe(2);
    }
  });
});

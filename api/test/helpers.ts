import { sql } from "drizzle-orm";
import { db } from "../src/db/client.js";
import { accounts, cats } from "../src/db/schema.js";

export interface TestCat {
  catId: string;
  accountId: string;
  name: string;
}

// Wipe all data and create fresh cats with known balances.
// Runs against the real dockerized Postgres — these tests prove DB behavior,
// so mocking the DB would prove nothing.
export async function resetDb(
  seed: Array<{ name: string; balance: number }>,
): Promise<Map<string, TestCat>> {
  await db.execute(
    sql`truncate table ledger_entries, transfers, accounts, cats cascade`,
  );
  const result = new Map<string, TestCat>();
  for (const s of seed) {
    const [cat] = await db.insert(cats).values({ name: s.name }).returning();
    const [account] = await db
      .insert(accounts)
      .values({ catId: cat!.id, balance: s.balance })
      .returning();
    result.set(s.name, { catId: cat!.id, accountId: account!.id, name: s.name });
  }
  return result;
}

export async function getBalance(catId: string): Promise<number> {
  const rows = await db.execute(
    sql`select balance from accounts where cat_id = ${catId}`,
  );
  return Number(rows.rows[0]!.balance);
}

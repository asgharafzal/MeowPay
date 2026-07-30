import { db, pool } from "./client.js";
import { accounts, cats } from "./schema.js";

const SEED_CATS: Array<{ name: string; balance: number }> = [
  { name: "Whiskers", balance: 500 },
  { name: "Mittens", balance: 300 },
  { name: "Shadow", balance: 750 },
  { name: "Luna", balance: 120 },
  { name: "Biscuit", balance: 0 },
];

// Idempotent: safe to run repeatedly — existing cats are left untouched so
// balances accumulated through transfers are never reset.
async function main() {
  for (const seed of SEED_CATS) {
    const inserted = await db
      .insert(cats)
      .values({ name: seed.name })
      .onConflictDoNothing()
      .returning();
    const cat = inserted[0];
    if (!cat) {
      console.log(`cat ${seed.name} already exists, skipping`);
      continue;
    }
    await db.insert(accounts).values({ catId: cat.id, balance: seed.balance });
    console.log(`seeded ${seed.name} with ${seed.balance} treats`);
  }
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

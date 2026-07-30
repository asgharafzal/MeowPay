import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const cats = pgTable("cats", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// One account per cat. `balance` is a cached value derived from ledger_entries —
// the ledger is the source of truth; the CHECK is the last line of defense
// against overdraw even if application logic is buggy.
export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    catId: uuid("cat_id").notNull().references(() => cats.id),
    balance: bigint("balance", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("balance_non_negative", sql`${t.balance} >= 0`),
    uniqueIndex("accounts_cat_id_unique").on(t.catId),
  ],
);

// Immutable record of each money movement. The idempotency key makes retries safe:
// the same key can never create a second transfer.
export const transfers = pgTable(
  "transfers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fromAccountId: uuid("from_account_id").notNull().references(() => accounts.id),
    toAccountId: uuid("to_account_id").notNull().references(() => accounts.id),
    amount: bigint("amount", { mode: "number" }).notNull(),
    status: text("status").notNull().default("completed"),
    idempotencyKey: text("idempotency_key").notNull(),
    // Hash of the request payload, so a replayed key with a *different* payload
    // can be detected and rejected instead of silently returning the wrong transfer.
    requestHash: text("request_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("amount_positive", sql`${t.amount} > 0`),
    check("no_self_transfer", sql`${t.fromAccountId} <> ${t.toAccountId}`),
    uniqueIndex("transfers_idempotency_key_unique").on(t.idempotencyKey),
  ],
);

// Double-entry ledger: exactly two rows per transfer (debit negative, credit positive)
// that sum to zero. Append-only — never updated, never deleted.
export const ledgerEntries = pgTable("ledger_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  transferId: uuid("transfer_id").notNull().references(() => transfers.id),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  amount: bigint("amount", { mode: "number" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

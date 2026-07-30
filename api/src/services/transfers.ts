import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { accounts, ledgerEntries, transfers } from "../db/schema.js";
import { AppError } from "../errors.js";

export interface TransferRequest {
  fromCatId: string;
  toCatId: string;
  amount: number;
  idempotencyKey: string;
}

export interface TransferResult {
  transferId: string;
  fromCatId: string;
  toCatId: string;
  amount: number;
  status: string;
  createdAt: string;
  replayed: boolean;
}

function hashRequest(req: TransferRequest): string {
  return createHash("sha256")
    .update(`${req.fromCatId}|${req.toCatId}|${req.amount}`)
    .digest("hex");
}

async function findByIdempotencyKey(
  db: Db,
  req: TransferRequest,
): Promise<TransferResult | null> {
  const existing = await db.query.transfers.findFirst({
    where: eq(transfers.idempotencyKey, req.idempotencyKey),
  });
  if (!existing) return null;
  if (existing.requestHash !== hashRequest(req)) {
    throw new AppError(
      "IDEMPOTENCY_CONFLICT",
      "This idempotency key was already used with a different payload.",
    );
  }
  // Replay: return the stored transfer — same id, no new money movement.
  const [fromAcc, toAcc] = await Promise.all([
    db.query.accounts.findFirst({ where: eq(accounts.id, existing.fromAccountId) }),
    db.query.accounts.findFirst({ where: eq(accounts.id, existing.toAccountId) }),
  ]);
  return {
    transferId: existing.id,
    fromCatId: fromAcc!.catId,
    toCatId: toAcc!.catId,
    amount: existing.amount,
    status: existing.status,
    createdAt: existing.createdAt.toISOString(),
    replayed: true,
  };
}

export async function executeTransfer(
  db: Db,
  req: TransferRequest,
): Promise<TransferResult> {
  // App-layer validation (defense layer 1).
  if (!Number.isInteger(req.amount) || req.amount <= 0) {
    throw new AppError("INVALID_AMOUNT", "Amount must be a positive whole number of treats.");
  }
  if (req.fromCatId === req.toCatId) {
    throw new AppError("SELF_TRANSFER", "A cat cannot send treats to itself.");
  }

  // Idempotency replay check before doing any work.
  const replayed = await findByIdempotencyKey(db, req);
  if (replayed) return replayed;

  const [fromAccount, toAccount] = await Promise.all([
    db.query.accounts.findFirst({ where: eq(accounts.catId, req.fromCatId) }),
    db.query.accounts.findFirst({ where: eq(accounts.catId, req.toCatId) }),
  ]);
  if (!fromAccount) throw new AppError("CAT_NOT_FOUND", "Sending cat does not exist.");
  if (!toAccount) throw new AppError("CAT_NOT_FOUND", "Receiving cat does not exist.");

  try {
    return await db.transaction(async (tx) => {
      // Defense layer 2: lock both account rows FOR UPDATE, always in id order,
      // so two opposing transfers (A→B and B→A) can never deadlock.
      const [firstId, secondId] = [fromAccount.id, toAccount.id].sort();
      const locked = await tx.execute(
        sql`select id, balance from accounts where id in (${firstId}, ${secondId}) order by id for update`,
      );
      const balances = new Map(
        locked.rows.map((r) => [r.id as string, Number(r.balance)]),
      );
      const fromBalance = balances.get(fromAccount.id)!;

      if (fromBalance < req.amount) {
        throw new AppError(
          "INSUFFICIENT_FUNDS",
          `Not enough treats: balance is ${fromBalance}, tried to send ${req.amount}.`,
        );
      }

      const inserted = await tx
        .insert(transfers)
        .values({
          fromAccountId: fromAccount.id,
          toAccountId: toAccount.id,
          amount: req.amount,
          idempotencyKey: req.idempotencyKey,
          requestHash: hashRequest(req),
        })
        .returning();
      const transfer = inserted[0]!;

      // Double-entry: debit (negative) + credit (positive) sum to zero.
      await tx.insert(ledgerEntries).values([
        { transferId: transfer.id, accountId: fromAccount.id, amount: -req.amount },
        { transferId: transfer.id, accountId: toAccount.id, amount: req.amount },
      ]);

      await tx
        .update(accounts)
        .set({ balance: sql`${accounts.balance} - ${req.amount}` })
        .where(eq(accounts.id, fromAccount.id));
      await tx
        .update(accounts)
        .set({ balance: sql`${accounts.balance} + ${req.amount}` })
        .where(eq(accounts.id, toAccount.id));

      return {
        transferId: transfer.id,
        fromCatId: req.fromCatId,
        toCatId: req.toCatId,
        amount: req.amount,
        status: transfer.status,
        createdAt: transfer.createdAt.toISOString(),
        replayed: false,
      };
    });
  } catch (err) {
    // Two requests with the same new key can race past the replay check; the
    // unique constraint wins the race, and the loser resolves to the stored result.
    if (isUniqueViolation(err)) {
      const stored = await findByIdempotencyKey(db, req);
      if (stored) return stored;
    }
    throw err;
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}

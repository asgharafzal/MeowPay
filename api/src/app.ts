import cors from "@fastify/cors";
import { desc, eq, inArray, or, sql } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "./db/client.js";
import { accounts, cats, transfers } from "./db/schema.js";
import { AppError } from "./errors.js";
import { executeTransfer } from "./services/transfers.js";

export function buildApp() {
  const app = Fastify({ logger: false });

  app.register(cors, { origin: true });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) {
      return reply
        .status(err.statusCode)
        .send({ error: { code: err.code, message: err.message } });
    }
    if (err.validation) {
      return reply
        .status(400)
        .send({ error: { code: "INVALID_AMOUNT", message: err.message } });
    }
    app.log?.error?.(err);
    console.error(err);
    return reply
      .status(500)
      .send({ error: { code: "INTERNAL", message: "Something went wrong." } });
  });

  app.get("/health", async () => {
    await db.execute(sql`select 1`);
    return { ok: true };
  });

  app.get("/cats", async () => {
    const rows = await db
      .select({
        id: cats.id,
        name: cats.name,
        balance: accounts.balance,
      })
      .from(cats)
      .innerJoin(accounts, eq(accounts.catId, cats.id))
      .orderBy(cats.name);
    return { cats: rows };
  });

  app.post<{
    Body: { fromCatId: string; toCatId: string; amount: number };
    Headers: { "idempotency-key"?: string };
  }>(
    "/transfers",
    {
      schema: {
        body: {
          type: "object",
          required: ["fromCatId", "toCatId", "amount"],
          properties: {
            fromCatId: { type: "string", format: "uuid" },
            toCatId: { type: "string", format: "uuid" },
            amount: { type: "number" },
          },
        },
      },
    },
    async (req, reply) => {
      const idempotencyKey = req.headers["idempotency-key"];
      if (!idempotencyKey || typeof idempotencyKey !== "string") {
        throw new AppError(
          "IDEMPOTENCY_KEY_REQUIRED",
          "The Idempotency-Key header is required so retries are safe.",
        );
      }
      const result = await executeTransfer(db, {
        fromCatId: req.body.fromCatId,
        toCatId: req.body.toCatId,
        amount: req.body.amount,
        idempotencyKey,
      });
      return reply.status(result.replayed ? 200 : 201).send({ transfer: result });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/cats/:id/transfers",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (req) => {
      const account = await db.query.accounts.findFirst({
        where: eq(accounts.catId, req.params.id),
      });
      if (!account) throw new AppError("CAT_NOT_FOUND", "Cat does not exist.");

      const rows = await db
        .select({
          id: transfers.id,
          fromAccountId: transfers.fromAccountId,
          toAccountId: transfers.toAccountId,
          amount: transfers.amount,
          status: transfers.status,
          createdAt: transfers.createdAt,
        })
        .from(transfers)
        .where(
          or(
            eq(transfers.fromAccountId, account.id),
            eq(transfers.toAccountId, account.id),
          ),
        )
        .orderBy(desc(transfers.createdAt))
        .limit(50);

      // Resolve account ids to cat names for display.
      const accountIds = [
        ...new Set(rows.flatMap((r) => [r.fromAccountId, r.toAccountId])),
      ];
      const names = accountIds.length
        ? await db
            .select({ accountId: accounts.id, name: cats.name })
            .from(accounts)
            .innerJoin(cats, eq(cats.id, accounts.catId))
            .where(inArray(accounts.id, accountIds))
        : [];
      const nameByAccount = new Map(names.map((n) => [n.accountId, n.name]));

      return {
        transfers: rows.map((r) => ({
          id: r.id,
          direction: r.fromAccountId === account.id ? "sent" : "received",
          counterparty:
            r.fromAccountId === account.id
              ? nameByAccount.get(r.toAccountId)
              : nameByAccount.get(r.fromAccountId),
          amount: r.amount,
          status: r.status,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  );

  return app;
}

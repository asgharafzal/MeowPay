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
pnpm api:dev                # starts the API on http://localhost:3001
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

## Layout

```
apps/
  api/          NestJS backend
packages/       shared code (added in phase 3)
docker-compose.yml
.env.example
```

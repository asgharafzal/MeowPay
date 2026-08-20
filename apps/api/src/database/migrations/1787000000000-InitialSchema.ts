import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * The whole MeowPay schema, written by hand.
 *
 * It is hand-written, not generated, because the interesting part of this
 * project IS the schema: which rules the database refuses to break. A
 * generated migration gives you columns. It does not give you a CHECK that
 * makes an overdraft impossible, or a trigger that makes history unchangeable.
 *
 * The rule behind every constraint below: money rules belong in the database,
 * not only in the service. Application code can be walked around - by a
 * migration, a background job, a second service, or a developer with a psql
 * window open. The database cannot.
 */
export class InitialSchema1787000000000 implements MigrationInterface {
  name = 'InitialSchema1787000000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    // -----------------------------------------------------------------------
    // 0. Refuse to run on a Postgres that is too old.
    //
    // We use uuidv7(), which is built in from Postgres 18. Without this guard
    // the failure would be "function uuidv7() does not exist", which sends the
    // next person hunting for a missing extension.
    // -----------------------------------------------------------------------
    await queryRunner.query(`
      DO $$
      BEGIN
        IF current_setting('server_version_num')::int < 180000 THEN
          RAISE EXCEPTION
            'MeowPay needs PostgreSQL 18 or newer (found %). uuidv7() is built in from 18.',
            current_setting('server_version');
        END IF;
      END
      $$;
    `)

    // -----------------------------------------------------------------------
    // Shared trigger function: keep updated_at honest.
    //
    // Doing this in the database rather than in the application means the
    // column is right even when a row is changed by a script or by hand.
    // -----------------------------------------------------------------------
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION set_updated_at()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        NEW.updated_at = now();
        RETURN NEW;
      END;
      $$;
    `)

    // -----------------------------------------------------------------------
    // 1. cats - who is sending and receiving
    // -----------------------------------------------------------------------
    await queryRunner.query(`
      CREATE TABLE cats (
        id           uuid        PRIMARY KEY DEFAULT uuidv7(),
        handle       text        NOT NULL,
        display_name text        NOT NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),

        -- Two cats cannot both be @whiskers. Without this, "send to @whiskers"
        -- has more than one right answer, and money reaches a stranger.
        CONSTRAINT uq_cats_handle UNIQUE (handle),

        -- One shape only: @ then lowercase letters, digits, underscores.
        -- Stops @Whiskers and @whiskers being treated as two different cats.
        CONSTRAINT ck_cats_handle_format CHECK (handle ~ '^@[a-z0-9_]{2,20}$'),

        CONSTRAINT ck_cats_display_name_present CHECK (length(btrim(display_name)) > 0)
      );
    `)

    // -----------------------------------------------------------------------
    // 2. accounts - the wallets
    // -----------------------------------------------------------------------
    await queryRunner.query(`
      CREATE TABLE accounts (
        id            uuid        PRIMARY KEY DEFAULT uuidv7(),
        cat_id        uuid        NOT NULL REFERENCES cats(id) ON DELETE RESTRICT,
        currency      text        NOT NULL,
        kind          text        NOT NULL DEFAULT 'CUSTOMER',
        balance_minor bigint      NOT NULL DEFAULT 0,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),

        -- One wallet per cat per currency.
        -- If a cat ever had two treat wallets, "what is your balance" would
        -- have no single answer, and "take 30 treats" would not know which
        -- wallet to take them from.
        -- This unique index is also the index we read balances with.
        CONSTRAINT uq_accounts_cat_currency UNIQUE (cat_id, currency),

        -- Currency codes are upper case, 3 to 10 characters. Blocks 'treat'
        -- and 'Treat' being stored next to 'TREAT' as if they were different.
        CONSTRAINT ck_accounts_currency_format
          CHECK (currency = upper(currency) AND length(currency) BETWEEN 3 AND 10),

        CONSTRAINT ck_accounts_kind CHECK (kind IN ('CUSTOMER', 'ISSUER')),

        -- THE OVERDRAFT WALL.
        -- A customer wallet can never go below zero. Not by a bug, not by a
        -- race, not by a hand-written UPDATE. If this ever fires, the service
        -- has a bug - it should have been caught long before the database.
        --
        -- The one ISSUER account is exempt, because a negative issuer balance
        -- is what "money exists in the world" looks like in double-entry.
        CONSTRAINT ck_accounts_balance_not_negative
          CHECK (kind = 'ISSUER' OR balance_minor >= 0)
      );
    `)

    // Exactly one issuer per currency. A partial unique index: it only applies
    // to rows where kind = 'ISSUER', so customers are untouched by it.
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_accounts_one_issuer_per_currency
        ON accounts (currency)
        WHERE kind = 'ISSUER';
    `)

    await queryRunner.query(`
      CREATE TRIGGER trg_accounts_set_updated_at
        BEFORE UPDATE ON accounts
        FOR EACH ROW EXECUTE FUNCTION set_updated_at();
    `)

    // -----------------------------------------------------------------------
    // 3. transfers - the instruction
    // -----------------------------------------------------------------------
    await queryRunner.query(`
      CREATE TABLE transfers (
        id                     uuid        PRIMARY KEY DEFAULT uuidv7(),
        source_account_id      uuid        NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        destination_account_id uuid        NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        amount_minor           bigint      NOT NULL,
        currency               text        NOT NULL,
        status                 text        NOT NULL,
        failure_code           text,
        note                   text,
        created_at             timestamptz NOT NULL DEFAULT now(),

        -- Sending 0 is pointless. Sending -500 would be a way to pull money
        -- OUT of someone else's wallet, which is the whole game.
        CONSTRAINT ck_transfers_amount_positive CHECK (amount_minor > 0),

        -- Sending to yourself would make the service lock the same row twice
        -- and would put two entries on one account for one transfer.
        CONSTRAINT ck_transfers_not_self
          CHECK (source_account_id <> destination_account_id),

        CONSTRAINT ck_transfers_status CHECK (status IN ('COMPLETED', 'FAILED')),

        -- A completed transfer has no failure reason. A failed one must say why.
        -- Without this, 'FAILED' with an empty reason is a support ticket
        -- nobody can answer.
        CONSTRAINT ck_transfers_failure_code_matches_status CHECK (
          (status = 'COMPLETED' AND failure_code IS NULL) OR
          (status = 'FAILED'    AND failure_code IS NOT NULL)
        ),

        CONSTRAINT ck_transfers_note_length
          CHECK (note IS NULL OR length(note) <= 140)
      );
    `)

    // -----------------------------------------------------------------------
    // 4. ledger_entries - the book, and the truth
    // -----------------------------------------------------------------------
    await queryRunner.query(`
      CREATE TABLE ledger_entries (
        id            uuid        PRIMARY KEY DEFAULT uuidv7(),
        transfer_id   uuid        NOT NULL REFERENCES transfers(id) ON DELETE RESTRICT,
        account_id    uuid        NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        direction     text        NOT NULL,
        amount_minor  bigint      NOT NULL,
        balance_after bigint      NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now(),

        CONSTRAINT ck_ledger_direction CHECK (direction IN ('DEBIT', 'CREDIT')),

        -- Amounts are always positive. Which way the money went is carried by
        -- the direction column, never by a minus sign. One way to say one thing.
        CONSTRAINT ck_ledger_amount_positive CHECK (amount_minor > 0),

        -- THE DOUBLE-ENTRY SHAPE, enforced by the database.
        -- One transfer can have at most one DEBIT and at most one CREDIT.
        -- Two debits for one transfer - the classic "money created from
        -- nothing" bug - is not a mistake we have to remember not to make.
        -- It is impossible to write.
        CONSTRAINT uq_ledger_one_entry_per_direction UNIQUE (transfer_id, direction)
      );
    `)

    // The history screen: "the last 20 things that happened to this account".
    // account_id narrows, then id DESC is already in order, so Postgres reads
    // the rows straight off the index with no sorting step.
    // uuidv7 makes this work: v7 ids climb with time, so newest id = newest row.
    await queryRunner.query(`
      CREATE INDEX ix_ledger_entries_account_id_desc
        ON ledger_entries (account_id, id DESC);
    `)

    // Note: we do NOT add an index on (transfer_id) alone.
    // uq_ledger_one_entry_per_direction is an index on (transfer_id, direction),
    // and Postgres can use the leading column of an index by itself. So the
    // receipt screen's "both legs of this transfer" query is already covered.
    // A second index would only slow every write down for nothing.

    // -----------------------------------------------------------------------
    // 4b. Make the ledger append-only, for real.
    //
    // "We never update the ledger" is a promise. Promises get broken at 3am
    // during an incident. This is a wall.
    // -----------------------------------------------------------------------
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION ledger_entries_are_append_only()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        RAISE EXCEPTION
          'ledger_entries is append-only. % is not allowed. To correct a mistake, write a new reversing pair of entries.',
          TG_OP
          USING ERRCODE = 'restrict_violation';
      END;
      $$;
    `)

    await queryRunner.query(`
      CREATE TRIGGER trg_ledger_entries_no_update
        BEFORE UPDATE ON ledger_entries
        FOR EACH ROW EXECUTE FUNCTION ledger_entries_are_append_only();
    `)

    await queryRunner.query(`
      CREATE TRIGGER trg_ledger_entries_no_delete
        BEFORE DELETE ON ledger_entries
        FOR EACH ROW EXECUTE FUNCTION ledger_entries_are_append_only();
    `)

    // TRUNCATE does not fire row-level triggers - it removes rows without
    // looking at them. So it needs its own statement-level trigger, or the
    // whole ledger could be wiped by one word.
    await queryRunner.query(`
      CREATE TRIGGER trg_ledger_entries_no_truncate
        BEFORE TRUNCATE ON ledger_entries
        FOR EACH STATEMENT EXECUTE FUNCTION ledger_entries_are_append_only();
    `)

    // -----------------------------------------------------------------------
    // 5. idempotency_keys - "I already answered this"
    // -----------------------------------------------------------------------
    await queryRunner.query(`
      CREATE TABLE idempotency_keys (
        cat_id          uuid        NOT NULL REFERENCES cats(id) ON DELETE RESTRICT,
        key             text        NOT NULL,
        request_hash    text        NOT NULL,
        transfer_id     uuid        REFERENCES transfers(id) ON DELETE RESTRICT,
        response_status integer     NOT NULL,
        response_body   jsonb       NOT NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),

        -- One row per key per cat. This is also the race guard: two copies of
        -- the same request arriving together cannot both insert this row.
        -- Keys are scoped per cat so one customer cannot guess or reuse
        -- another customer's key.
        CONSTRAINT pk_idempotency_keys PRIMARY KEY (cat_id, key),

        CONSTRAINT ck_idempotency_key_length CHECK (length(key) BETWEEN 8 AND 255),

        -- Exactly a SHA-256 in lowercase hex. Catches a truncated or
        -- differently-hashed value being stored, which would silently turn
        -- conflict detection off.
        CONSTRAINT ck_idempotency_request_hash_is_sha256
          CHECK (request_hash ~ '^[0-9a-f]{64}$'),

        CONSTRAINT ck_idempotency_response_status
          CHECK (response_status BETWEEN 100 AND 599)
      );
    `)

    // Serves the nightly cleanup: DELETE ... WHERE created_at < now() - 24h.
    // Keys expire. Transfers never do. That difference in lifetime is the main
    // reason this is its own table rather than a column on `transfers`.
    await queryRunner.query(`
      CREATE INDEX ix_idempotency_keys_created_at ON idempotency_keys (created_at);
    `)
  }

  /**
   * Down migrations matter. A migration you cannot undo is a one-way door, and
   * the moment to find that out is not during a bad deploy.
   * Dropped in reverse order so foreign keys never block us.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS idempotency_keys;`)
    await queryRunner.query(`DROP TABLE IF EXISTS ledger_entries;`)
    await queryRunner.query(`DROP FUNCTION IF EXISTS ledger_entries_are_append_only();`)
    await queryRunner.query(`DROP TABLE IF EXISTS transfers;`)
    await queryRunner.query(`DROP TABLE IF EXISTS accounts;`)
    await queryRunner.query(`DROP TABLE IF EXISTS cats;`)
    await queryRunner.query(`DROP FUNCTION IF EXISTS set_updated_at();`)
  }
}

import type { NamespacedMigrations } from '@archlin/db/migrations';
import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

const OWNER_COLUMN = 'owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE';

const TABLES = {
  fixture_sync_marks: 'aggregate_id uuid NOT NULL, PRIMARY KEY (owner_id, aggregate_id)',
  fixture_pings: 'event_id uuid NOT NULL, received_count int NOT NULL DEFAULT 1, PRIMARY KEY (owner_id, event_id)',
  fixture_audit: 'event_id uuid NOT NULL, PRIMARY KEY (owner_id, event_id)',
  fixture_files: 'blob_sha256 text NOT NULL, PRIMARY KEY (owner_id, blob_sha256)',
  fixture_switches: 'fail_ping boolean NOT NULL DEFAULT false, fail_audit boolean NOT NULL DEFAULT false, PRIMARY KEY (owner_id)',
} as const;

const tables: Migration = {
  async up(db) {
    for (const [table, columns] of Object.entries(TABLES)) {
      await sql.raw(`CREATE TABLE public.${table} (${OWNER_COLUMN}, ${columns})`).execute(db);
      await sql.raw(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`).execute(db);
      await sql
        .raw(
          `CREATE POLICY ${table}_owner ON public.${table} FOR ALL TO cortex_app
             USING (owner_id = nullif(current_setting('app.owner_id', true), '')::uuid)
             WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), '')::uuid)`,
        )
        .execute(db);
      await sql.raw(`GRANT SELECT, INSERT, UPDATE ON public.${table} TO cortex_app`).execute(db);
    }
  },
};

const kinds: Migration = {
  async up(db) {
    await sql
      .raw(
        `INSERT INTO public.entity_kinds (kind, module_id) VALUES ('fixture.item', 'fixture'), ('fixture.part', 'fixture') ON CONFLICT (kind) DO NOTHING`,
      )
      .execute(db);
  },
};

const itemTexts: Migration = {
  async up(db) {
    await sql
      .raw(
        `CREATE TABLE public.fixture_item_texts (
          ${OWNER_COLUMN},
          entity_id uuid NOT NULL,
          aliases text[] NOT NULL DEFAULT '{}',
          body text NOT NULL DEFAULT '',
          PRIMARY KEY (owner_id, entity_id),
          FOREIGN KEY (owner_id, entity_id) REFERENCES public.entities (owner_id, id) ON DELETE CASCADE
        )`,
      )
      .execute(db);
    await sql.raw('ALTER TABLE public.fixture_item_texts ENABLE ROW LEVEL SECURITY').execute(db);
    await sql
      .raw(
        `CREATE POLICY fixture_item_texts_owner ON public.fixture_item_texts FOR ALL TO cortex_app
           USING (owner_id = nullif(current_setting('app.owner_id', true), '')::uuid)
           WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), '')::uuid)`,
      )
      .execute(db);
    await sql.raw('GRANT SELECT, INSERT, UPDATE, DELETE ON public.fixture_item_texts TO cortex_app').execute(db);
  },
};

const itemDue: Migration = {
  async up(db) {
    await sql
      .raw(
        `CREATE TABLE public.fixture_item_due (
          ${OWNER_COLUMN},
          entity_id uuid NOT NULL,
          due_on date NOT NULL,
          done boolean NOT NULL DEFAULT false,
          PRIMARY KEY (owner_id, entity_id),
          FOREIGN KEY (owner_id, entity_id) REFERENCES public.entities (owner_id, id) ON DELETE CASCADE
        )`,
      )
      .execute(db);
    await sql.raw('ALTER TABLE public.fixture_item_due ENABLE ROW LEVEL SECURITY').execute(db);
    await sql
      .raw(
        `CREATE POLICY fixture_item_due_owner ON public.fixture_item_due FOR ALL TO cortex_app
           USING (owner_id = nullif(current_setting('app.owner_id', true), '')::uuid)
           WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), '')::uuid)`,
      )
      .execute(db);
    await sql.raw('GRANT SELECT, INSERT, UPDATE, DELETE ON public.fixture_item_due TO cortex_app').execute(db);
  },
};

export const fixtureMigrations: NamespacedMigrations = {
  namespace: 'fixture',
  migrations: {
    '202611111300_tables': tables,
    '202611121010_kinds': kinds,
    '202611171400_item_texts': itemTexts,
    '202612111100_item_due': itemDue,
  },
};

import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

// Static statements only.
const OWNER = `nullif(current_setting('app.owner_id', true), '')::uuid`;

// The client capture id is unique per owner so a retried capture returns the stored item instead of a duplicate.
const STATEMENTS = [
  `CREATE TABLE public.inbox_items (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    source_adapter text NOT NULL CHECK (source_adapter IN ('share', 'quick', 'api')),
    source_label text CHECK (char_length(source_label) BETWEEN 1 AND 120),
    raw_text text NOT NULL CHECK (char_length(raw_text) <= 100000),
    url text CHECK (char_length(url) <= 2048),
    parsed jsonb NOT NULL CHECK (jsonb_typeof(parsed) = 'object'),
    status text NOT NULL CHECK (status IN ('new', 'snoozed', 'triaged', 'discarded')),
    snoozed_until timestamptz,
    result_entity_id uuid,
    client_capture_id uuid NOT NULL,
    request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL,
    triaged_at timestamptz,
    discarded_at timestamptz,
    CONSTRAINT inbox_items_owner_id_uk UNIQUE (owner_id, id),
    CONSTRAINT inbox_items_client_capture_uk UNIQUE (owner_id, client_capture_id),
    CONSTRAINT inbox_items_result_fk FOREIGN KEY (owner_id, result_entity_id)
      REFERENCES public.entities (owner_id, id) ON DELETE SET NULL (result_entity_id),
    CONSTRAINT inbox_items_snooze_state CHECK ((status = 'snoozed') = (snoozed_until IS NOT NULL)),
    CONSTRAINT inbox_items_triage_state CHECK ((status = 'triaged') = (triaged_at IS NOT NULL)),
    CONSTRAINT inbox_items_discard_state CHECK ((status = 'discarded') = (discarded_at IS NOT NULL))
  )`,
  `CREATE INDEX inbox_items_open_idx ON public.inbox_items (owner_id, created_at, id) WHERE status IN ('new', 'snoozed')`,
  `CREATE INDEX inbox_items_snoozed_idx ON public.inbox_items (owner_id, snoozed_until) WHERE status = 'snoozed'`,
  `CREATE INDEX inbox_items_discarded_idx ON public.inbox_items (owner_id, discarded_at) WHERE status = 'discarded'`,

  `CREATE TABLE public.inbox_item_files (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    inbox_item_id uuid NOT NULL,
    position int NOT NULL CHECK (position BETWEEN 0 AND 4),
    blob_sha256 text NOT NULL CHECK (blob_sha256 ~ '^[0-9a-f]{64}$'),
    filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
    mime text NOT NULL CHECK (char_length(mime) BETWEEN 1 AND 255),
    size bigint NOT NULL CHECK (size > 0),
    CONSTRAINT inbox_item_files_position_uk UNIQUE (inbox_item_id, position),
    CONSTRAINT inbox_item_files_item_fk FOREIGN KEY (owner_id, inbox_item_id)
      REFERENCES public.inbox_items (owner_id, id) ON DELETE CASCADE,
    CONSTRAINT inbox_item_files_blob_fk FOREIGN KEY (owner_id, blob_sha256)
      REFERENCES public.blobs (owner_id, sha256) ON DELETE RESTRICT
  )`,
  `CREATE INDEX inbox_item_files_blob_idx ON public.inbox_item_files (owner_id, blob_sha256)`,

  ...['inbox_items', 'inbox_item_files'].flatMap((table) => [
    `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`,
    `CREATE POLICY ${table}_owner ON public.${table} FOR ALL TO cortex_app
       USING (owner_id = ${OWNER}) WITH CHECK (owner_id = ${OWNER})`,
  ]),

  `GRANT SELECT, INSERT, UPDATE, DELETE ON public.inbox_items TO cortex_app`,
  `GRANT SELECT, INSERT, DELETE ON public.inbox_item_files TO cortex_app`,
];

export const captureMigration: Migration = {
  async up(db) {
    for (const statement of STATEMENTS) {
      await sql.raw(statement).execute(db);
    }
  },
};

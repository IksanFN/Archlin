import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

// Static statements only.
const OWNER = `nullif(current_setting('app.owner_id', true), '')::uuid`;

const STATEMENTS = [
  `DO $$ BEGIN
    IF (SELECT string_to_array(extversion, '.')::int[] FROM pg_extension WHERE extname = 'vector') < ARRAY[0, 8, 0] THEN
      RAISE EXCEPTION 'pgvector 0.8.0 or newer is required for iterative index scans';
    END IF;
  END $$`,

  // Wrapper pinned to the explicit dictionary so generated columns can call unaccent as IMMUTABLE.
  `CREATE FUNCTION public.f_unaccent(text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
    AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$`,
  `REVOKE ALL ON FUNCTION public.f_unaccent(text) FROM PUBLIC`,
  `GRANT EXECUTE ON FUNCTION public.f_unaccent(text) TO cortex_app`,

  `CREATE TABLE public.search_documents (
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    entity_id uuid NOT NULL,
    kind text NOT NULL,
    title text NOT NULL CHECK (char_length(title) <= 500),
    aliases_text text NOT NULL,
    context_text text NOT NULL CHECK (char_length(context_text) <= 20000),
    body_text text NOT NULL CHECK (char_length(body_text) <= 200000),
    body_truncated boolean NOT NULL,
    summary text,
    facets jsonb NOT NULL,
    text_hash text NOT NULL CHECK (text_hash ~ '^[0-9a-f]{64}$'),
    doc_hash text NOT NULL CHECK (doc_hash ~ '^[0-9a-f]{64}$'),
    title_key text GENERATED ALWAYS AS (lower(public.f_unaccent(title || ' ' || aliases_text))) STORED,
    fuzzy_text text GENERATED ALWAYS AS (lower(public.f_unaccent(title || ' ' || aliases_text || ' ' || coalesce(summary, '')))) STORED,
    tsv tsvector GENERATED ALWAYS AS (
      setweight(to_tsvector('simple', public.f_unaccent(title || ' ' || aliases_text)), 'A') ||
      setweight(to_tsvector('simple', public.f_unaccent(context_text)), 'B') ||
      setweight(to_tsvector('simple', public.f_unaccent(body_text)), 'C')) STORED,
    keyword_stale boolean NOT NULL DEFAULT false,
    indexed_at timestamptz NOT NULL,
    embed_seq bigint NOT NULL DEFAULT 1 CHECK (embed_seq >= 1),
    embedded_seq bigint NOT NULL DEFAULT 0 CHECK (embedded_seq >= 0 AND embedded_seq <= embed_seq),
    embed_requested_at timestamptz NOT NULL,
    embed_generation text CHECK (char_length(embed_generation) <= 120),
    embed_lease_until timestamptz,
    embed_attempts int NOT NULL DEFAULT 0 CHECK (embed_attempts >= 0),
    embed_error text CHECK (embed_error IN ('provider_failed')),
    PRIMARY KEY (owner_id, entity_id),
    CONSTRAINT search_documents_entity_fk FOREIGN KEY (owner_id, entity_id, kind)
      REFERENCES public.entities (owner_id, id, kind) ON DELETE CASCADE
  )`,
  `CREATE INDEX search_documents_tsv_idx ON public.search_documents USING gin (tsv)`,
  `CREATE INDEX search_documents_fuzzy_idx ON public.search_documents USING gin (fuzzy_text gin_trgm_ops)`,
  `CREATE INDEX search_documents_title_key_idx ON public.search_documents USING gin (title_key gin_trgm_ops)`,
  `CREATE INDEX search_documents_facets_idx ON public.search_documents USING gin (facets)`,
  `CREATE INDEX search_documents_embed_due_idx ON public.search_documents (owner_id, embed_requested_at)
    WHERE embedded_seq < embed_seq AND embed_error IS NULL`,
  `CREATE INDEX search_documents_stale_idx ON public.search_documents (owner_id) WHERE keyword_stale`,

  `CREATE TABLE public.search_chunks (
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    entity_id uuid NOT NULL,
    model_key text NOT NULL CHECK (char_length(model_key) BETWEEN 1 AND 120),
    chunk_index int NOT NULL CHECK (chunk_index BETWEEN 0 AND 127),
    heading_path text NOT NULL,
    text text NOT NULL,
    input_hash text NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
    embedding vector(384) NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (owner_id, entity_id, model_key, chunk_index),
    FOREIGN KEY (owner_id, entity_id) REFERENCES public.search_documents (owner_id, entity_id) ON DELETE CASCADE
  )`,
  `CREATE INDEX search_chunks_embedding_idx ON public.search_chunks USING hnsw (embedding vector_cosine_ops)`,

  `CREATE TABLE public.search_history (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    query text NOT NULL CHECK (char_length(query) BETWEEN 1 AND 200),
    created_at timestamptz NOT NULL,
    CONSTRAINT search_history_owner_id_uk UNIQUE (owner_id, id)
  )`,
  `CREATE INDEX search_history_owner_created_idx ON public.search_history (owner_id, created_at DESC)`,

  ...['search_documents', 'search_chunks', 'search_history'].flatMap((table) => [
    `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`,
    `CREATE POLICY ${table}_owner ON public.${table} FOR ALL TO cortex_app
       USING (owner_id = ${OWNER}) WITH CHECK (owner_id = ${OWNER})`,
  ]),

  `GRANT SELECT, INSERT, UPDATE, DELETE ON public.search_documents TO cortex_app`,
  `GRANT SELECT, INSERT, DELETE ON public.search_chunks TO cortex_app`,
  `GRANT SELECT, INSERT, DELETE ON public.search_history TO cortex_app`,
];

export const searchMigration: Migration = {
  async up(db) {
    for (const statement of STATEMENTS) {
      await sql.raw(statement).execute(db);
    }
  },
};

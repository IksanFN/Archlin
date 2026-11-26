import type { ColumnType, Generated, GeneratedAlways } from 'kysely';

export type SearchEmbedError = 'provider_failed';

// pg returns bigint columns as strings and pgvector columns in bracketed literal form.
export interface SearchDocumentsTable {
  owner_id: string;
  entity_id: string;
  kind: string;
  title: string;
  aliases_text: string;
  context_text: string;
  body_text: string;
  body_truncated: boolean;
  summary: string | null;
  facets: ColumnType<unknown, string, string>;
  text_hash: string;
  doc_hash: string;
  title_key: GeneratedAlways<string>;
  fuzzy_text: GeneratedAlways<string>;
  tsv: GeneratedAlways<string>;
  keyword_stale: Generated<boolean>;
  indexed_at: Date;
  embed_seq: ColumnType<string, string | number | undefined, string | number>;
  embedded_seq: ColumnType<string, string | number | undefined, string | number>;
  embed_requested_at: Date;
  embed_generation: ColumnType<string | null, string | null | undefined, string | null>;
  embed_lease_until: ColumnType<Date | null, Date | null | undefined, Date | null>;
  embed_attempts: Generated<number>;
  embed_error: ColumnType<SearchEmbedError | null, SearchEmbedError | null | undefined, SearchEmbedError | null>;
}

export interface SearchChunksTable {
  owner_id: string;
  entity_id: string;
  model_key: string;
  chunk_index: number;
  heading_path: string;
  text: string;
  input_hash: string;
  embedding: ColumnType<string, string, never>;
  created_at: Date;
}

export interface SearchHistoryTable {
  id: string;
  owner_id: string;
  query: string;
  created_at: Date;
}

export interface SearchDatabase {
  search_documents: SearchDocumentsTable;
  search_chunks: SearchChunksTable;
  search_history: SearchHistoryTable;
}

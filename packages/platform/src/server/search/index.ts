export * from './embedding';
export { platformHandlers } from './index-handlers';
export { createSearchIndexer } from './indexer';
export type { IndexOutcome, SearchIndexer } from './indexer';
export type {
  SearchChunksTable,
  SearchDatabase,
  SearchDocumentsTable,
  SearchEmbedError,
  SearchHistoryTable,
} from './schema';
export { boundSearchDocument, CONTEXT_MAX_CHARS, KEYWORD_BODY_MAX_CHARS, stripControlChars } from './text-bounds';
export type { BoundedDocument } from './text-bounds';

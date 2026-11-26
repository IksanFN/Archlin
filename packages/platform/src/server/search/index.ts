export {
  CHUNK_BODY_TOKENS,
  CHUNK_OVERLAP_TOKENS,
  CHUNKER_VERSION,
  HEADING_PREFIX_TOKENS,
  MAX_CHUNKS_PER_ENTITY,
  PREFIX_RESERVE_TOKENS,
  chunkInputHash,
  chunkSource,
  embeddingGeneration,
} from './chunker';
export type { Chunk, TokenCounter } from './chunker';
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

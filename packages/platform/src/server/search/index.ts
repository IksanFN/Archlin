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
export {
  createSearchEmbeddingTask,
  EMBED_BATCH,
  EMBED_DEBOUNCE_MS,
  EMBED_LEASE_MS,
  EMBED_MAX_ATTEMPTS,
  EMBED_ROUND_SIZE,
  EMBED_TASK_INTERVAL_MS,
} from './embedding-task';
export { createSearchReconcileTask, RECONCILE_BATCH, RECONCILE_INTERVAL_MS } from './reconcile-task';
export { fuseRrf, RRF_K } from './fusion';
export type { FusedHit, RankedHit, StrategyResult } from './fusion';
export { parseQuery, toTsQueries } from './query-parser';
export type { ParsedQuery, TsQueries } from './query-parser';
export { HEADLINE_OPTIONS, HEADLINE_START, HEADLINE_STOP, parseHeadline, plainSnippet } from './snippet';
export { parseSearchSettings, SearchSettingsError, searchSettingsSchema } from './settings';
export type { SearchSettings, SearchSettingsErrorCode } from './settings';
export { candidateFilter, resolveFilters } from './filters';
export type { ResolvedFilters } from './filters';
export { DeadlineError, withDeadline } from './deadline';
export {
  applySemanticSession,
  createFullTextStrategy,
  createFuzzyStrategy,
  createSemanticStrategy,
  HEADLINE_INPUT_MAX_CHARS,
  SEMANTIC_CHUNK_CANDIDATES,
  STRATEGY_CANDIDATES,
  StrategyUnavailableError,
} from './strategies';
export type { SearchStrategy, StrategyContext } from './strategies';
export { hydrateHits } from './hydrate';
export { createSearchService } from './search-service';
export type { SearchService, SuggestTitlesInput } from './search-service';
export { RELATED_BODY_CHARS, RELATED_CANDIDATES, RELATED_TERMS } from './related';
export type { RelatedHit, RelatedInput, RelatedResult } from './related';

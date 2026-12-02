import { SEARCH_OFFSET_MAX } from '@archlin/platform/contracts';
import type { SearchHit } from '@archlin/platform/contracts';
import { SEARCH_PAGE_SIZE } from './search-params';

// The server rejects offsets above SEARCH_OFFSET_MAX, so "load more" ends there even when it reports more results.
export function nextOffset(loadedPages: number, hasMore: boolean): number | null {
  if (!hasMore) return null;
  const offset = loadedPages * SEARCH_PAGE_SIZE;
  return offset > SEARCH_OFFSET_MAX ? null : offset;
}

// Ranking is recomputed per request, so a later page can repeat a hit the list already holds.
export function appendHits(
  current: readonly SearchHit[],
  incoming: readonly SearchHit[],
): { items: SearchHit[]; firstNewIndex: number } {
  const seen = new Set(current.map((hit) => hit.entityId));
  const fresh = incoming.filter((hit) => !seen.has(hit.entityId));
  return { items: [...current, ...fresh], firstNewIndex: current.length };
}

import type { SearchHit } from '@archlin/platform/contracts';
import { SEARCH_OFFSET_MAX } from '@archlin/platform/contracts';
import { describe, expect, it } from 'vitest';
import { SEARCH_PAGE_SIZE } from './search-params';
import { appendHits, nextOffset } from './search-paging';

function hit(entityId: string): SearchHit {
  return {
    entityId,
    kind: 'kb.page',
    title: entityId,
    icon: null,
    parentId: null,
    spaceSlug: 'kerja',
    spaceName: 'Kerja',
    breadcrumbs: [],
    snippet: [],
    reasons: ['keyword'],
    score: 1,
  };
}

describe('nextOffset', () => {
  it('is null when the server has no more results', () => {
    expect(nextOffset(1, false)).toBeNull();
  });

  it('advances one page per loaded page', () => {
    expect(nextOffset(1, true)).toBe(SEARCH_PAGE_SIZE);
    expect(nextOffset(2, true)).toBe(SEARCH_PAGE_SIZE * 2);
  });

  it('stops at the highest offset the server accepts even when more results exist', () => {
    const lastAllowedPages = Math.floor(SEARCH_OFFSET_MAX / SEARCH_PAGE_SIZE);
    expect(nextOffset(lastAllowedPages, true)).toBe(SEARCH_PAGE_SIZE * lastAllowedPages);
    expect(nextOffset(lastAllowedPages + 1, true)).toBeNull();
  });
});

describe('appendHits', () => {
  it('appends new hits and reports where they start', () => {
    const merged = appendHits([hit('a'), hit('b')], [hit('c')]);
    expect(merged.items.map((item) => item.entityId)).toEqual(['a', 'b', 'c']);
    expect(merged.firstNewIndex).toBe(2);
  });

  it('drops hits the list already holds, as results can shift between requests', () => {
    const merged = appendHits([hit('a'), hit('b')], [hit('b'), hit('c')]);
    expect(merged.items.map((item) => item.entityId)).toEqual(['a', 'b', 'c']);
    expect(merged.firstNewIndex).toBe(2);
  });
});

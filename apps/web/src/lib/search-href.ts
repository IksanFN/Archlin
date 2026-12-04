import type { SearchHit } from '@archlin/platform/contracts';

export interface SearchHref {
  to: '/s/$spaceSlug/p/$entityId';
  params: { spaceSlug: string; entityId: string };
}

// An attachment has no page of its own, so it opens the page that holds it.
export function searchHref(hit: Pick<SearchHit, 'kind' | 'entityId' | 'parentId' | 'spaceSlug'>): SearchHref | null {
  if (hit.kind === 'kb.page') return { to: '/s/$spaceSlug/p/$entityId', params: { spaceSlug: hit.spaceSlug, entityId: hit.entityId } };
  if (hit.kind === 'kb.attachment' && hit.parentId !== null) {
    return { to: '/s/$spaceSlug/p/$entityId', params: { spaceSlug: hit.spaceSlug, entityId: hit.parentId } };
  }
  return null;
}

import { describe, expect, it } from 'vitest';
import { searchHref } from './search-href';

describe('searchHref', () => {
  it('maps pages to themselves and attachments to their parent page', () => {
    expect(searchHref({ kind: 'kb.page', entityId: 'p', parentId: null, spaceSlug: 'kerja' })).toEqual({
      to: '/s/$spaceSlug/p/$entityId',
      params: { spaceSlug: 'kerja', entityId: 'p' },
    });
    expect(searchHref({ kind: 'kb.attachment', entityId: 'a', parentId: 'p', spaceSlug: 'kerja' })?.params.entityId).toBe('p');
    expect(searchHref({ kind: 'kb.attachment', entityId: 'a', parentId: null, spaceSlug: 'kerja' })).toBeNull();
    expect(searchHref({ kind: 'task.task', entityId: 't', parentId: null, spaceSlug: 'kerja' })).toBeNull();
  });

  it('ignores the parent of a page', () => {
    expect(searchHref({ kind: 'kb.page', entityId: 'child', parentId: 'root', spaceSlug: 'kerja' })?.params.entityId).toBe('child');
  });
});

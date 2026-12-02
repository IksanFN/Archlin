import { SEARCH_QUERY_MAX, searchInputSchema } from '@archlin/platform/contracts';
import { describe, expect, it } from 'vitest';
import {
  SEARCH_PAGE_SIZE,
  activeFilterCount,
  hasFilters,
  patchParams,
  searchPageParamsSchema,
  toSearchInput,
  withoutFilters,
} from './search-params';

const SPACE = '11111111-1111-4111-8111-111111111111';
const TYPE = '22222222-2222-4222-8222-222222222222';
const TAG = '33333333-3333-4333-8333-333333333333';
const TAG_TWO = '44444444-4444-4444-8444-444444444444';

describe('searchPageParamsSchema', () => {
  it('falls back to safe defaults for broken params', () => {
    expect(searchPageParamsSchema.parse({ q: 1, scope: '../x', space: 'nope', tags: ['x'], from: '2026-13-01' }))
      .toEqual({ q: '', scope: 'all' });
  });

  it('returns every field, so a value it drops cannot come back from the raw url search', () => {
    const parsed = searchPageParamsSchema.parse({ space: 'nope', tags: 'x' });
    expect(Object.keys(parsed).sort()).toEqual(['from', 'q', 'scope', 'space', 'tags', 'to', 'type']);
    expect(parsed.space).toBeUndefined();
    expect(parsed.tags).toBeUndefined();
  });

  it('fills defaults when params are empty and drops over-limit values', () => {
    expect(searchPageParamsSchema.parse({})).toEqual({ q: '', scope: 'all' });
    expect(
      searchPageParamsSchema.parse({
        q: 'a'.repeat(SEARCH_QUERY_MAX + 1),
        tags: Array.from({ length: 21 }, () => TAG),
        to: 'not-a-date',
        type: 'bad-id',
      }),
    ).toEqual({ q: '', scope: 'all' });
  });

  it('round-trips a valid full param set', () => {
    const full = {
      q: 'postgres',
      scope: 'kb.page',
      space: SPACE,
      type: TYPE,
      tags: [TAG, TAG_TWO],
      from: '2026-11-01',
      to: '2026-11-17',
    };
    expect(searchPageParamsSchema.parse(full)).toEqual(full);
  });
});

describe('toSearchInput', () => {
  it('maps params to a search input with only the filters that are set', () => {
    const input = toSearchInput({ q: 'db', scope: 'kb.page', space: SPACE, tags: [TAG] }, 20);
    expect(input).toEqual({
      q: 'db',
      scope: ['kb.page'],
      filters: { spaceIds: [SPACE], tagIds: [TAG] },
      limit: SEARCH_PAGE_SIZE,
      offset: 20,
    });
    expect(searchInputSchema.parse(input)).toEqual(input);
    expect(withoutFilters({ q: 'db', scope: 'all', space: SPACE })).toEqual({ q: 'db', scope: 'all' });
  });

  it('maps type, from and to filters and satisfies searchInputSchema', () => {
    const input = toSearchInput(
      { q: '', scope: 'all', type: TYPE, from: '2026-11-01', to: '2026-11-17' },
      0,
    );
    expect(input).toEqual({
      q: '',
      scope: 'all',
      filters: { noteTypeIds: [TYPE], from: '2026-11-01', to: '2026-11-17' },
      limit: SEARCH_PAGE_SIZE,
      offset: 0,
    });
    expect(searchInputSchema.parse(input)).toEqual(input);
  });

  it('omits tagIds when tags is empty so the output passes searchInputSchema', () => {
    const input = toSearchInput({ q: 'notes', scope: 'all', tags: [] }, 0);
    expect(input).toEqual({
      q: 'notes',
      scope: 'all',
      filters: {},
      limit: SEARCH_PAGE_SIZE,
      offset: 0,
    });
    expect('tagIds' in input.filters).toBe(false);
    expect(searchInputSchema.parse(input)).toEqual(input);
  });
});

describe('hasFilters', () => {
  it('is false when only q, scope or empty tags are set', () => {
    expect(hasFilters({ q: 'db', scope: 'kb.page' })).toBe(false);
    expect(hasFilters({ q: '', scope: 'all', tags: [] })).toBe(false);
  });

  it('is true when any filter field is active', () => {
    expect(hasFilters({ q: '', scope: 'all', space: SPACE })).toBe(true);
    expect(hasFilters({ q: '', scope: 'all', type: TYPE })).toBe(true);
    expect(hasFilters({ q: '', scope: 'all', tags: [TAG] })).toBe(true);
    expect(hasFilters({ q: '', scope: 'all', from: '2026-11-01' })).toBe(true);
    expect(hasFilters({ q: '', scope: 'all', to: '2026-11-17' })).toBe(true);
  });
});

describe('activeFilterCount', () => {
  it('counts each filter once and tags as one filter', () => {
    expect(activeFilterCount({ q: 'x', scope: 'kb.page' })).toBe(0);
    expect(activeFilterCount({ q: '', scope: 'all', tags: [] })).toBe(0);
    expect(activeFilterCount({ q: '', scope: 'all', space: SPACE, tags: [TAG, TAG_TWO] })).toBe(2);
    expect(
      activeFilterCount({ q: '', scope: 'all', space: SPACE, type: TYPE, tags: [TAG], from: '2026-11-01', to: '2026-11-17' }),
    ).toBe(5);
  });
});

describe('patchParams', () => {
  it('sets a field and leaves the others', () => {
    expect(patchParams({ q: 'db', scope: 'all', space: SPACE }, { q: 'db backup' })).toEqual({
      q: 'db backup',
      scope: 'all',
      space: SPACE,
    });
  });

  it('removes a field patched to undefined, an empty tag list and an empty date, so the url stays minimal', () => {
    const base = { q: 'db', scope: 'all', space: SPACE, tags: [TAG], from: '2026-11-01' };
    expect(patchParams(base, { space: undefined })).toEqual({ q: 'db', scope: 'all', tags: [TAG], from: '2026-11-01' });
    expect(patchParams(base, { tags: [] })).toEqual({ q: 'db', scope: 'all', space: SPACE, from: '2026-11-01' });
    expect(patchParams(base, { from: '' })).toEqual({ q: 'db', scope: 'all', space: SPACE, tags: [TAG] });
  });
});

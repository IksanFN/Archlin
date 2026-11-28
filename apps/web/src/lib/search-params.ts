import { SEARCH_KIND_PATTERN, SEARCH_QUERY_MAX } from '@archlin/platform/contracts';
import type { SearchInput } from '@archlin/platform/contracts';
import { z } from 'zod';

export const SEARCH_PAGE_SIZE = 20;
export const SEARCH_PAGE_DEBOUNCE_MS = 250;

export interface SearchPageParams {
  q: string;
  scope: string;
  space?: string;
  type?: string;
  tags?: string[];
  from?: string;
  to?: string;
}

const rawSearchPageParamsSchema = z.object({
  q: z.string().max(SEARCH_QUERY_MAX).catch(''),
  scope: z.union([z.literal('all'), z.string().regex(SEARCH_KIND_PATTERN)]).catch('all'),
  space: z.uuid().optional().catch(undefined),
  type: z.uuid().optional().catch(undefined),
  tags: z.array(z.uuid()).max(20).optional().catch(undefined),
  from: z.iso.date().optional().catch(undefined),
  to: z.iso.date().optional().catch(undefined),
});

// Strip undefined optional keys so URL params stay minimal and match exactOptionalPropertyTypes.
export const searchPageParamsSchema: z.ZodType<SearchPageParams> = rawSearchPageParamsSchema.transform(
  (parsed): SearchPageParams => {
    const params: SearchPageParams = { q: parsed.q, scope: parsed.scope };
    if (parsed.space !== undefined) params.space = parsed.space;
    if (parsed.type !== undefined) params.type = parsed.type;
    if (parsed.tags !== undefined) params.tags = parsed.tags;
    if (parsed.from !== undefined) params.from = parsed.from;
    if (parsed.to !== undefined) params.to = parsed.to;
    return params;
  },
);

export function toSearchInput(params: SearchPageParams, offset: number): SearchInput {
  const filters: SearchInput['filters'] = {};
  if (params.space !== undefined) filters.spaceIds = [params.space];
  if (params.type !== undefined) filters.noteTypeIds = [params.type];
  if (params.tags !== undefined && params.tags.length > 0) filters.tagIds = [...params.tags];
  if (params.from !== undefined) filters.from = params.from;
  if (params.to !== undefined) filters.to = params.to;
  return {
    q: params.q,
    scope: params.scope === 'all' ? 'all' : [params.scope],
    filters,
    limit: SEARCH_PAGE_SIZE,
    offset,
  };
}

export function hasFilters(params: SearchPageParams): boolean {
  return (
    params.space !== undefined ||
    params.type !== undefined ||
    (params.tags !== undefined && params.tags.length > 0) ||
    params.from !== undefined ||
    params.to !== undefined
  );
}

export function withoutFilters(params: SearchPageParams): SearchPageParams {
  return { q: params.q, scope: params.scope };
}

import { z } from 'zod';
import type { Breadcrumb } from './tree';

export const SEARCH_QUERY_MAX = 200;
export const SEARCH_PAGE_MAX = 50;
export const SEARCH_OFFSET_MAX = 140;
export const RECENT_LIMIT = 8;
export const HISTORY_SHOWN = 5;
export const HISTORY_KEPT = 20;
export const TITLE_SUGGESTION_LIMIT = 10;

export type SearchStrategyId = 'fulltext' | 'fuzzy' | 'semantic';
export type SearchReason = 'keyword' | 'alias' | 'fuzzy' | 'semantic';

export interface SnippetPart {
  text: string;
  mark: boolean;
}

export interface SearchHit {
  entityId: string;
  kind: string;
  title: string;
  icon: string | null;
  parentId: string | null;
  spaceSlug: string;
  spaceName: string;
  breadcrumbs: Breadcrumb[];
  snippet: SnippetPart[];
  reasons: SearchReason[];
  score: number;
}

export type SearchResponse =
  | { mode: 'empty'; recent: SearchHit[]; history: string[] }
  | { mode: 'results' | 'browse'; items: SearchHit[]; hasMore: boolean; degraded: SearchStrategyId[] };

export interface SearchScope {
  kind: string;
  label: string;
}

export interface TitleSuggestion {
  entityId: string;
  kind: string;
  title: string;
  icon: string | null;
  spaceId: string;
  spaceSlug: string;
  spaceName: string;
}

export const SEARCH_KIND_PATTERN = /^[a-z][a-z0-9]{1,15}\.[a-z][a-zA-Z0-9]{0,47}$/;

export const searchInputSchema = z.strictObject({
  q: z.string().max(SEARCH_QUERY_MAX),
  scope: z.union([z.literal('all'), z.array(z.string().regex(SEARCH_KIND_PATTERN)).min(1).max(8)]),
  filters: z.strictObject({
    spaceIds: z.array(z.uuid()).min(1).max(20).optional(),
    noteTypeIds: z.array(z.uuid()).min(1).max(20).optional(),
    tagIds: z.array(z.uuid()).min(1).max(20).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  }),
  limit: z.int().min(1).max(SEARCH_PAGE_MAX).default(20),
  offset: z.int().min(0).max(SEARCH_OFFSET_MAX).default(0),
});
export type SearchInput = z.infer<typeof searchInputSchema>;

export const recordSearchInputSchema = z.strictObject({
  q: z.string().trim().min(1).max(SEARCH_QUERY_MAX),
});
export type RecordSearchInput = z.infer<typeof recordSearchInputSchema>;

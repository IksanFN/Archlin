import { ownerOf, sqlFor } from '@archlin/db/scoped';
import type { Clock, Ids, KindLookup, Logger, OwnerScope, OwnerUnitOfWork, ReadTx, WriteTx } from '@archlin/kernel';
import { sql } from 'kysely';
import { HISTORY_KEPT, HISTORY_SHOWN, RECENT_LIMIT, TITLE_SUGGESTION_LIMIT } from '../../contracts';
import type {
  SearchInput,
  SearchReason,
  SearchResponse,
  SearchScope,
  SearchStrategyId,
  SnippetPart,
  TitleSuggestion,
} from '../../contracts';
import { withDeadline } from './deadline';
import type { EmbeddingProvider } from './embedding';
import { candidateFilter, resolveFilters } from './filters';
import type { ResolvedFilters } from './filters';
import { fuseRrf, limitSemanticOnly, SEMANTIC_ONLY_LIMIT } from './fusion';
import type { FusedHit, StrategyResult } from './fusion';
import { hydrateHits } from './hydrate';
import { parseQuery, toTsQueries } from './query-parser';
import { createRelatedWordStrategy, RELATED_CANDIDATES, RELATED_TIMEOUT_MS, snippetSources, trigramScores } from './related';
import type { RelatedInput, RelatedResult } from './related';
import type { SearchSettings } from './settings';
import { plainSnippet } from './snippet';
import { createFullTextStrategy, createFuzzyStrategy, createSemanticStrategy } from './strategies';
import type { SearchStrategy, StrategyContext } from './strategies';

export interface SuggestTitlesInput {
  q: string;
  kinds: readonly string[];
  activeSpaceId: string | null;
  excludeId: string | null;
  limit?: number;
}

export interface SearchService {
  search(scope: OwnerScope, input: SearchInput): Promise<SearchResponse>;
  recordQuery(tx: WriteTx, query: string): Promise<void>;
  clearHistory(tx: WriteTx): Promise<number>;
  suggestTitles(tx: ReadTx, input: SuggestTitlesInput): Promise<TitleSuggestion[]>;
  scopes(): SearchScope[];
  // Notes that resemble a long text, where search() would clip it and require every word.
  related(scope: OwnerScope, input: RelatedInput): Promise<RelatedResult>;
}

type DegradationCode = 'deadline' | 'embedding_unavailable' | '57014' | 'error';

// After deploy the search message is the health signal, so related() keeps its expected long-text timeouts apart.
const SEARCH_DEGRADED = 'search strategy degraded';
const RELATED_DEGRADED = 'related strategy degraded';

const BROWSE_BODY_CHARS = 400;
const STRATEGY_ORDER: readonly SearchStrategyId[] = ['fulltext', 'fuzzy', 'semantic'];

// Only codes from a fixed set are logged, so an unexpected error cannot carry text into the log.
function degradationCode(err: unknown): DegradationCode {
  const code = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
  return code === 'deadline' || code === 'embedding_unavailable' || code === '57014' ? code : 'error';
}

function reasonsOf(hit: FusedHit): SearchReason[] {
  const reasons: SearchReason[] = [];
  if (hit.strategies.includes('fulltext')) {
    reasons.push('keyword');
    if (hit.alias) reasons.push('alias');
  }
  if (hit.strategies.includes('fuzzy')) reasons.push('fuzzy');
  if (hit.strategies.includes('semantic')) reasons.push('semantic');
  return reasons;
}

function snippetOf(hit: FusedHit): SnippetPart[] | null {
  return hit.snippets.fulltext ?? hit.snippets.semantic ?? hit.snippets.fuzzy ?? null;
}

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

const hasNoFilters = (input: SearchInput): boolean =>
  input.scope === 'all' &&
  input.filters.spaceIds === undefined &&
  input.filters.noteTypeIds === undefined &&
  input.filters.tagIds === undefined &&
  input.filters.from === undefined &&
  input.filters.to === undefined;

export function createSearchService(deps: {
  uow: OwnerUnitOfWork;
  registry: KindLookup;
  provider: EmbeddingProvider;
  settings: SearchSettings;
  clock: Clock;
  ids: Ids;
  logger: Logger;
}): SearchService {
  const { uow, registry, provider, settings, clock, ids, logger } = deps;
  const semantic = createSemanticStrategy({ uow, provider, settings });
  const strategies: readonly SearchStrategy[] = [
    createFullTextStrategy({ uow, settings }),
    createFuzzyStrategy({ uow, settings }),
    semantic,
  ];
  const relatedStrategies: readonly SearchStrategy[] = [createRelatedWordStrategy({ uow }), semantic];

  async function emptyState(scope: OwnerScope): Promise<SearchResponse> {
    const kinds = registry.searchableKinds.filter((kind) => registry.treeableKinds.includes(kind));
    return uow.read(scope, async (tx) => {
      const db = sqlFor(tx);
      const { rows: recentRows } = await sql<{ entity_id: string; summary: string | null }>`
        select e.id as entity_id, d.summary
        from public.entities e
        inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
        left join public.search_documents d on d.owner_id = e.owner_id and d.entity_id = e.id
        where e.deleted_at is null
          and e.last_viewed_at is not null
          and e.kind = any(${kinds}::text[])
          and s.archived_at is null
        order by e.last_viewed_at desc, e.id asc
        limit ${RECENT_LIMIT}`.execute(db);
      const recent = await hydrateHits(
        tx,
        recentRows.map((row) => ({
          entityId: row.entity_id,
          score: 0,
          reasons: [],
          snippet: plainSnippet(row.summary ?? ''),
        })),
      );
      const { rows: historyRows } = await sql<{ query: string }>`
        select query from public.search_history
        order by created_at desc, id desc
        limit ${HISTORY_SHOWN}`.execute(db);
      return { mode: 'empty', recent, history: historyRows.map((row) => row.query) };
    });
  }

  async function browse(scope: OwnerScope, input: SearchInput, filters: ResolvedFilters): Promise<SearchResponse> {
    const ts = toTsQueries(parseQuery(input.q));
    return uow.read(scope, async (tx) => {
      const { rows } = await sql<{ entity_id: string; snippet_source: string }>`
        select d.entity_id, coalesce(d.summary, left(d.body_text, ${BROWSE_BODY_CHARS})) as snippet_source
        from public.search_documents d
        inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
        inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
        where ${candidateFilter(filters, ts)}
        order by e.updated_at desc, e.id asc
        limit ${input.limit + 1} offset ${input.offset}`.execute(sqlFor(tx));
      const items = await hydrateHits(
        tx,
        rows.slice(0, input.limit).map((row) => ({
          entityId: row.entity_id,
          score: 0,
          reasons: [],
          snippet: plainSnippet(row.snippet_source),
        })),
      );
      return { mode: 'browse', items, hasMore: rows.length > input.limit, degraded: [] };
    });
  }

  async function runStrategies(
    candidates: readonly SearchStrategy[],
    ctx: StrategyContext,
    budget: { message: string; timeoutMs: number },
  ): Promise<{ results: StrategyResult[]; degraded: SearchStrategyId[] }> {
    const active = STRATEGY_ORDER.flatMap((id) => candidates.filter((strategy) => strategy.id === id)).filter(
      (strategy) => settings.weights[strategy.id] > 0,
    );
    const settled = await Promise.allSettled(active.map((strategy) => withDeadline(strategy.search(ctx), budget.timeoutMs)));

    const results: StrategyResult[] = [];
    const degraded: SearchStrategyId[] = [];
    settled.forEach((outcome, index) => {
      const strategy = active[index];
      if (strategy === undefined) return;
      if (outcome.status === 'fulfilled') {
        results.push({ id: strategy.id, weight: settings.weights[strategy.id], hits: outcome.value });
        return;
      }
      degraded.push(strategy.id);
      logger.warn({ strategy: strategy.id, errorCode: degradationCode(outcome.reason) }, budget.message);
    });
    return { results, degraded };
  }

  async function fused(ctx: StrategyContext): Promise<{ hits: FusedHit[]; degraded: SearchStrategyId[] }> {
    const budget = { message: SEARCH_DEGRADED, timeoutMs: settings.strategyTimeoutMs };
    const { results, degraded } = await runStrategies(strategies, ctx, budget);
    return { hits: limitSemanticOnly(fuseRrf(results), SEMANTIC_ONLY_LIMIT), degraded };
  }

  async function related(scope: OwnerScope, input: RelatedInput): Promise<RelatedResult> {
    const filters: ResolvedFilters = {
      kinds: [...input.kinds],
      spaceIds: null,
      noteTypeIds: null,
      tagIds: null,
      updatedFrom: null,
      updatedBefore: null,
    };
    // Both strategies read only `text`, so the whole capture goes there instead of the clipped form of a typed query.
    const query = { ...parseQuery(input.text), text: input.text };
    const ts = { positive: null, excluded: null, phrase: null };
    const budget = { message: RELATED_DEGRADED, timeoutMs: RELATED_TIMEOUT_MS };
    const { results, degraded } = await runStrategies(relatedStrategies, { scope, query, ts, filters }, budget);
    const capped = results.map((result) => ({ ...result, hits: result.hits.slice(0, RELATED_CANDIDATES) }));
    const top = fuseRrf(capped).slice(0, input.limit);
    logger.debug({ textLength: input.text.length, results: top.length, degraded }, 'related search');
    if (top.length === 0) return { items: [], degraded };

    const scores = new Map(
      capped.flatMap((result) => (result.id === 'semantic' ? result.hits.map((hit) => [hit.entityId, hit.score] as const) : [])),
    );
    const entityIds = top.map((hit) => hit.entityId);
    const hits = await uow.read(scope, async (tx) => {
      const sources = await snippetSources(tx, entityIds);
      return hydrateHits(
        tx,
        top.map((hit) => ({
          entityId: hit.entityId,
          score: hit.score,
          reasons: reasonsOf(hit),
          snippet: hit.snippets.semantic ?? plainSnippet(sources.get(hit.entityId) ?? ''),
        })),
      );
    });
    const timeoutMs = RELATED_TIMEOUT_MS;
    const trigrams = await withDeadline(trigramScores(uow, scope, { text: input.text, entityIds, timeoutMs }), timeoutMs).catch(
      (err: unknown) => {
        logger.warn({ strategy: 'fuzzy', errorCode: degradationCode(err) }, RELATED_DEGRADED);
        return null;
      },
    );
    const items = hits.map((hit) => ({
      hit,
      semantic: scores.get(hit.entityId) ?? null,
      trigram: trigrams === null ? null : (trigrams.get(hit.entityId) ?? 0),
    }));
    return { items, degraded: trigrams === null ? [...degraded, 'fuzzy'] : degraded };
  }

  async function ranked(scope: OwnerScope, input: SearchInput, filters: ResolvedFilters): Promise<SearchResponse> {
    const query = parseQuery(input.q);
    const { hits, degraded } = await fused({ scope, query, ts: toTsQueries(query), filters });
    const page = hits.slice(input.offset, input.offset + input.limit);

    const items = await uow.read(scope, async (tx) => {
      const bare = page.filter((hit) => snippetOf(hit) === null).map((hit) => hit.entityId);
      const summaries = new Map<string, string | null>();
      if (bare.length > 0) {
        const { rows } = await sql<{ entity_id: string; summary: string | null }>`
          select entity_id, summary from public.search_documents where entity_id = any(${bare}::uuid[])`.execute(
          sqlFor(tx),
        );
        for (const row of rows) summaries.set(row.entity_id, row.summary);
      }
      return hydrateHits(
        tx,
        page.map((hit) => ({
          entityId: hit.entityId,
          score: hit.score,
          reasons: reasonsOf(hit),
          snippet: snippetOf(hit) ?? plainSnippet(summaries.get(hit.entityId) ?? ''),
        })),
      );
    });
    return { mode: 'results', items, hasMore: hits.length > input.offset + input.limit, degraded };
  }

  return {
    related,

    async search(scope, input) {
      const query = parseQuery(input.q);
      if (query.isEmpty && hasNoFilters(input)) return emptyState(scope);

      const filters = await uow.read(scope, (tx) => resolveFilters(tx, input, registry));
      const response = query.hasPositive ? await ranked(scope, input, filters) : await browse(scope, input, filters);
      if (response.mode !== 'empty') {
        logger.debug(
          { queryLength: input.q.length, results: response.items.length, degraded: response.degraded },
          'search',
        );
      }
      return response;
    },

    async recordQuery(tx, query) {
      const trimmed = query.trim();
      if (trimmed === '') return;
      const db = sqlFor(tx);
      const id = ids.uuidv7();
      await sql`
        insert into public.search_history (id, owner_id, query, created_at)
        values (${id}, ${ownerOf(tx)}, ${trimmed}, ${clock.now()})`.execute(db);
      await sql`delete from public.search_history where lower(query) = lower(${trimmed}) and id <> ${id}`.execute(db);
      await sql`
        delete from public.search_history
        where id in (select id from public.search_history order by created_at desc, id desc offset ${HISTORY_KEPT})`.execute(
        db,
      );
    },

    async clearHistory(tx) {
      const { rows } = await sql<{ id: string }>`delete from public.search_history returning id`.execute(sqlFor(tx));
      return rows.length;
    },

    async suggestTitles(tx, input) {
      const query = input.q.trim().replace(/\s+/g, ' ');
      const hasQuery = query !== '';
      const pattern = escapeLike(query);
      const limit = Math.min(input.limit ?? TITLE_SUGGESTION_LIMIT, TITLE_SUGGESTION_LIMIT);
      const { rows } = await sql<{
        entity_id: string;
        kind: string;
        title: string;
        icon: string | null;
        space_id: string;
        space_slug: string;
        space_name: string;
      }>`
        select e.id as entity_id, e.kind, e.title, e.icon, e.space_id, s.slug as space_slug, s.name as space_name
        from public.search_documents d
        inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
        inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
        where e.deleted_at is null
          and e.kind = any(${[...input.kinds]}::text[])
          and s.archived_at is null
          and e.id is distinct from ${input.excludeId}::uuid
          and (
            not ${hasQuery}::boolean
            or d.title_key like '%' || lower(public.f_unaccent(${pattern}::text)) || '%' escape '\\'
          )
        order by
          -- An exact title is what [[ resolves to, so it must survive the limit wherever it lives.
          (${hasQuery}::boolean and lower(e.title) = lower(${query}::text)) desc,
          (e.space_id is not distinct from ${input.activeSpaceId}::uuid) desc,
          (${hasQuery}::boolean and d.title_key like lower(public.f_unaccent(${pattern}::text)) || '%' escape '\\') desc,
          (case when ${hasQuery}::boolean then similarity(d.title_key, lower(public.f_unaccent(${query}::text))) else 0 end) desc,
          e.updated_at desc,
          e.id asc
        limit ${limit}`.execute(sqlFor(tx));
      return rows.map((row) => ({
        entityId: row.entity_id,
        kind: row.kind,
        title: row.title,
        icon: row.icon,
        spaceId: row.space_id,
        spaceSlug: row.space_slug,
        spaceName: row.space_name,
      }));
    },

    scopes() {
      return registry.searchableKinds.map((kind) => ({ kind, label: registry.entityKind(kind)?.label ?? kind }));
    },
  };
}

import { sqlFor } from '@archlin/db/scoped';
import type { OwnerUnitOfWork, ReadTx } from '@archlin/kernel';
import { sql } from 'kysely';
import type { SearchHit, SearchStrategyId } from '../../contracts';
import { candidateFilter } from './filters';
import { parseQuery } from './query-parser';
import type { SearchDatabase } from './schema';
import type { SearchSettings } from './settings';
import type { SearchStrategy } from './strategies';

export const RELATED_CANDIDATES = 10;
export const RELATED_TERMS = 16;
export const RELATED_BODY_CHARS = 50_000;

const TERM_MIN_CHARS = 3;
const SNIPPET_SOURCE_CHARS = 400;

export interface RelatedInput {
  text: string;
  kinds: readonly string[];
  limit: number;
}

export interface RelatedHit {
  hit: SearchHit;
  semantic: number | null;
  trigram: number;
}

export interface RelatedResult {
  items: RelatedHit[];
  degraded: SearchStrategyId[];
}

// A captured message is not a query, so its quotes and hyphens are punctuation rather than search syntax.
function relatedTerms(text: string): string[] {
  return parseQuery(text.replace(/["-]/g, ' '))
    .terms.filter((term) => term.length >= TERM_MIN_CHARS)
    .slice(0, RELATED_TERMS);
}

// Any shared word qualifies and ranking sorts them out; a long capture would almost never match every word.
export function createRelatedWordStrategy(deps: { uow: OwnerUnitOfWork; settings: SearchSettings }): SearchStrategy {
  const { uow, settings } = deps;
  const timeout = `${settings.strategyTimeoutMs}ms`;

  return {
    id: 'fulltext',

    async search(ctx) {
      const terms = relatedTerms(ctx.query.text);
      if (terms.length === 0) return [];
      return uow.read(ctx.scope, async (tx) => {
        const db = sqlFor<SearchDatabase>(tx);
        await sql`select set_config('statement_timeout', ${timeout}, true)`.execute(db);
        // NOT MATERIALIZED keeps the match inside the scan filter, as in the full text strategy.
        const { rows } = await sql<{ entity_id: string; score: number }>`
          with q as not materialized (
            select to_tsquery('simple', public.f_unaccent(${terms.join(' | ')})) as query
          )
          select d.entity_id, ts_rank_cd('{0.1,0.4,0.7,1.0}', d.tsv, q.query, 32)::double precision as score
          from q
          cross join public.search_documents d
          inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
          inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
          where d.tsv @@ q.query
            and ${candidateFilter(ctx.filters, ctx.ts)}
          order by score desc, e.updated_at desc, d.entity_id asc
          limit ${RELATED_CANDIDATES}`.execute(db);
        return rows.map((row) => ({ entityId: row.entity_id, score: row.score, snippet: null, alias: false }));
      });
    },
  };
}

// Computed only for the few notes that will be shown: how much of the capture already reads inside each one.
export async function describeRelated(
  tx: ReadTx,
  text: string,
  entityIds: readonly string[],
): Promise<Map<string, { trigram: number; snippetSource: string }>> {
  const { rows } = await sql<{ entity_id: string; trigram: number; snippet_source: string }>`
    select
      d.entity_id,
      word_similarity(
        lower(public.f_unaccent(${text})),
        lower(public.f_unaccent(d.title || ' ' || left(d.body_text, ${RELATED_BODY_CHARS})))
      )::double precision as trigram,
      coalesce(d.summary, left(d.body_text, ${SNIPPET_SOURCE_CHARS})) as snippet_source
    from public.search_documents d
    where d.entity_id = any(${[...entityIds]}::uuid[])`.execute(sqlFor<SearchDatabase>(tx));
  return new Map(rows.map((row) => [row.entity_id, { trigram: row.trigram, snippetSource: row.snippet_source }]));
}

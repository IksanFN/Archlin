import { sqlFor } from '@archlin/db/scoped';
import type { OwnerScope, OwnerUnitOfWork } from '@archlin/kernel';
import { sql } from 'kysely';
import type { QueryExecutorProvider, RawBuilder } from 'kysely';
import type { SearchStrategyId, SnippetPart } from '../../contracts';
import type { EntitiesDatabase } from '../entities';
import { embeddingGeneration } from './chunker';
import { EmbeddingUnavailableError } from './embedding';
import type { EmbeddingProvider } from './embedding';
import { candidateFilter } from './filters';
import type { ResolvedFilters } from './filters';
import type { RankedHit } from './fusion';
import type { ParsedQuery, TsQueries } from './query-parser';
import type { SearchDatabase } from './schema';
import type { SearchSettings } from './settings';
import { HEADLINE_OPTIONS, parseHeadline, plainSnippet } from './snippet';

export const STRATEGY_CANDIDATES = 50;
export const SEMANTIC_CHUNK_CANDIDATES = 200;
export const HEADLINE_INPUT_MAX_CHARS = 50_000;

const FUZZY_MIN_CHARS = 3;
const FUZZY_BODY_FALLBACK_CHARS = 400;

// Transaction-local pgvector settings; the planner test runs EXPLAIN under the same ones.
export async function applySemanticSession(db: QueryExecutorProvider): Promise<void> {
  await sql`select set_config('hnsw.iterative_scan', 'relaxed_order', true)`.execute(db);
  await sql`select set_config('hnsw.ef_search', '100', true)`.execute(db);
}

type SearchStrategyDatabase = EntitiesDatabase & SearchDatabase;

export interface StrategyContext {
  scope: OwnerScope;
  query: ParsedQuery;
  ts: TsQueries;
  filters: ResolvedFilters;
}

export interface SearchStrategy {
  readonly id: SearchStrategyId;
  search(ctx: StrategyContext): Promise<RankedHit[]>;
}

export class StrategyUnavailableError extends Error {
  override readonly name = 'StrategyUnavailableError';
  readonly code = 'embedding_unavailable' as const;

  constructor(message = 'Search strategy is unavailable') {
    super(message);
  }
}

interface FullTextRow {
  entity_id: string;
  score: number;
  alias: boolean;
  headline: string;
}

interface FuzzyRow {
  entity_id: string;
  score: number;
  snippet_source: string;
}

interface SemanticRow {
  entity_id: string;
  score: number;
  chunk_text: string;
}

const vectorLiteral = (vector: readonly number[]): string => `[${vector.join(',')}]`;

function plainOrNull(text: string): SnippetPart[] | null {
  const parts = plainSnippet(text);
  return parts.length > 0 ? parts : null;
}

// Exported so the integration test runs EXPLAIN on the exact SQL executed by the semantic strategy.
export function semanticSql(
  ctx: Pick<StrategyContext, 'ts' | 'filters'>,
  vector: readonly number[],
  generation: string,
  semanticThreshold: number,
): RawBuilder<SemanticRow> {
  const vectorText = vectorLiteral(vector);
  return sql<SemanticRow>`
    with nearest as (
      select
        c.entity_id,
        (1 - (c.embedding <=> ${vectorText}::vector))::double precision as score,
        c.text as chunk_text,
        c.chunk_index
      from public.search_chunks c
      inner join public.search_documents d on d.owner_id = c.owner_id and d.entity_id = c.entity_id
      inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
      inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
      where c.model_key = ${generation}
        and ${candidateFilter(ctx.filters, ctx.ts)}
      order by c.embedding <=> ${vectorText}::vector
      limit ${SEMANTIC_CHUNK_CANDIDATES}
    ),
    best as (
      select distinct on (entity_id)
        entity_id,
        score,
        chunk_text
      from nearest
      where score >= ${semanticThreshold}
      order by entity_id, score desc, chunk_index asc
    )
    select entity_id, score, chunk_text
    from best
    order by score desc, entity_id asc
    limit ${STRATEGY_CANDIDATES}`;
}

export function createFullTextStrategy(deps: { uow: OwnerUnitOfWork; settings: SearchSettings }): SearchStrategy {
  const { uow, settings } = deps;
  const timeout = `${settings.strategyTimeoutMs}ms`;

  return {
    id: 'fulltext',

    async search(ctx) {
      const positive = ctx.ts.positive;
      if (positive === null) return [];

      return uow.read(ctx.scope, async (tx) => {
        const db = sqlFor<SearchStrategyDatabase>(tx);
        await sql`select set_config('statement_timeout', ${timeout}, true)`.execute(db);
        // MATERIALIZED bounds ts_headline work to the top STRATEGY_CANDIDATES rows. q is used twice, so without
        // NOT MATERIALIZED Postgres materializes it and checks tsv @@ query in a join instead of the scan filter.
        const { rows } = await sql<FullTextRow>`
          with q as not materialized (
            select to_tsquery('simple', public.f_unaccent(${positive})) as query
          ),
          ranked as materialized (
            select
              d.entity_id,
              ts_rank_cd('{0.1,0.4,0.7,1.0}', d.tsv, q.query, 32)::double precision as score,
              (d.aliases_text <> '' and to_tsvector('simple', public.f_unaccent(d.aliases_text)) @@ q.query) as alias,
              d.body_text,
              e.updated_at
            from q
            cross join public.search_documents d
            inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
            inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
            where d.tsv @@ q.query
              and ${candidateFilter(ctx.filters, ctx.ts)}
            order by score desc, e.updated_at desc, d.entity_id asc
            limit ${STRATEGY_CANDIDATES}
          )
          select
            r.entity_id,
            r.score,
            r.alias,
            ts_headline('simple', left(r.body_text, ${HEADLINE_INPUT_MAX_CHARS}), q.query, ${HEADLINE_OPTIONS}) as headline
          from ranked r
          cross join q
          order by r.score desc, r.updated_at desc, r.entity_id asc`.execute(db);

        return rows.map((row) => {
          const parts = parseHeadline(row.headline);
          return {
            entityId: row.entity_id,
            score: row.score,
            snippet: parts.some((part) => part.mark) ? parts : null,
            alias: row.alias,
          };
        });
      });
    },
  };
}

export function createFuzzyStrategy(deps: { uow: OwnerUnitOfWork; settings: SearchSettings }): SearchStrategy {
  const { uow, settings } = deps;
  const timeout = `${settings.strategyTimeoutMs}ms`;
  const threshold = String(settings.fuzzyThreshold);

  return {
    id: 'fuzzy',

    async search(ctx) {
      if (Array.from(ctx.query.text).length < FUZZY_MIN_CHARS) return [];

      return uow.read(ctx.scope, async (tx) => {
        const db = sqlFor<SearchStrategyDatabase>(tx);
        await sql`select set_config('statement_timeout', ${timeout}, true)`.execute(db);
        await sql`select set_config('pg_trgm.word_similarity_threshold', ${threshold}, true)`.execute(db);
        const { rows } = await sql<FuzzyRow>`
          with q as (
            select lower(public.f_unaccent(${ctx.query.text})) as term
          )
          select
            d.entity_id,
            word_similarity(q.term, d.fuzzy_text)::double precision as score,
            coalesce(d.summary, left(d.body_text, ${FUZZY_BODY_FALLBACK_CHARS})) as snippet_source
          from q
          cross join public.search_documents d
          inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
          inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
          where q.term <% d.fuzzy_text
            and ${candidateFilter(ctx.filters, ctx.ts)}
          order by score desc, e.updated_at desc, d.entity_id asc
          limit ${STRATEGY_CANDIDATES}`.execute(db);

        return rows.map((row) => ({
          entityId: row.entity_id,
          score: row.score,
          snippet: plainOrNull(row.snippet_source),
          alias: false,
        }));
      });
    },
  };
}

export function createSemanticStrategy(deps: {
  uow: OwnerUnitOfWork;
  provider: EmbeddingProvider;
  settings: SearchSettings;
}): SearchStrategy {
  const { uow, provider, settings } = deps;
  const timeout = `${settings.strategyTimeoutMs}ms`;

  return {
    id: 'semantic',

    async search(ctx) {
      if (ctx.query.text === '') return [];
      const modelKey = provider.modelKey;
      if (provider.status() !== 'ready' || modelKey === null) {
        throw new StrategyUnavailableError();
      }

      let vector: number[];
      try {
        vector = await provider.embedQuery(ctx.query.text);
      } catch (err) {
        if (err instanceof EmbeddingUnavailableError) throw new StrategyUnavailableError();
        throw err;
      }
      if (vector.length !== settings.embedding.dimensions || !vector.every(Number.isFinite)) {
        throw new Error('Embedding provider returned a malformed query vector');
      }

      const generation = embeddingGeneration(modelKey);
      return uow.read(ctx.scope, async (tx) => {
        const db = sqlFor<SearchStrategyDatabase>(tx);
        await sql`select set_config('statement_timeout', ${timeout}, true)`.execute(db);
        await applySemanticSession(db);
        const { rows } = await semanticSql(ctx, vector, generation, settings.semanticThreshold).execute(db);

        return rows.map((row) => ({
          entityId: row.entity_id,
          score: row.score,
          snippet: plainOrNull(row.chunk_text),
          alias: false,
        }));
      });
    },
  };
}

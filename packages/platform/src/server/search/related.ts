import { sqlFor } from '@archlin/db/scoped';
import type { OwnerScope, OwnerUnitOfWork, ReadTx } from '@archlin/kernel';
import { sql } from 'kysely';
import type { SearchHit, SearchStrategyId } from '../../contracts';
import { candidateFilter } from './filters';
import { wordsOf } from './query-parser';
import type { SearchDatabase } from './schema';
import type { SearchStrategy } from './strategies';

export const RELATED_CANDIDATES = 10;
export const RELATED_TERMS = 16;
// word_similarity grows faster than the text it scans: about 60 ms at 8,000 characters of shared words, 620 ms at 48,000.
export const RELATED_BODY_CHARS = 8_000;
// Suggestions load beside an opened item, not as typed search; embedding 1,000 characters alone took about 300 ms.
export const RELATED_TIMEOUT_MS = 1_000;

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
  // Null when the score could not be computed in time; `degraded` then lists 'fuzzy'.
  trigram: number | null;
}

export interface RelatedResult {
  items: RelatedHit[];
  degraded: SearchStrategyId[];
}

// Function words and chat filler of Indonesian and English: they match nearly every note and push real keywords out.
const COMMON_WORDS: ReadonlySet<string> = new Set(
  (
    'yang dan untuk dengan ini itu ada dari pada juga akan sudah belum tidak bisa saja atau karena jadi kalau kami kita ' +
    'saya aku kamu anda mereka dia oleh sebagai dalam lagi masih tapi tetapi bahwa agar supaya harus sangat lebih para ' +
    'hal tersebut adalah yaitu iya oke sip siap tolong mohon terima kasih makasih baik apa bagaimana gimana kenapa ' +
    'mengapa kapan siapa mana sini situ begitu gitu aja deh dong kok sih nih tuh cek jam hari ' +
    'the and for with this that from are was were have has had you your they them their not but can will just what ' +
    'when where which who how all any our out about into then than also been being there here its'
  ).split(' '),
);
const NUMBER_ONLY = /^\p{N}+$/u;

// A captured message is not a typed query, so nothing in it is clipped or read as search syntax. Longer words go first
// (the sort is stable), because they tend to name the subject while short ones are common to many notes.
export function relatedTerms(text: string): string[] {
  return [...new Set(wordsOf(text))]
    .filter((term) => term.length >= TERM_MIN_CHARS && !COMMON_WORDS.has(term) && !NUMBER_ONLY.test(term))
    .sort((a, b) => b.length - a.length)
    .slice(0, RELATED_TERMS);
}

// Any shared word qualifies and ranking sorts them out; a long capture would almost never match every word.
// ts_rank, not ts_rank_cd: nearly every note can match, and cover density cost 1.7 times as much on 10k notes.
export function createRelatedWordStrategy(deps: { uow: OwnerUnitOfWork }): SearchStrategy {
  const { uow } = deps;
  const timeout = `${RELATED_TIMEOUT_MS}ms`;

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
          select d.entity_id, ts_rank('{0.1,0.4,0.7,1.0}', d.tsv, q.query, 32)::double precision as score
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

export async function snippetSources(tx: ReadTx, entityIds: readonly string[]): Promise<Map<string, string>> {
  const { rows } = await sql<{ entity_id: string; snippet_source: string }>`
    select d.entity_id, coalesce(d.summary, left(d.body_text, ${SNIPPET_SOURCE_CHARS})) as snippet_source
    from public.search_documents d
    where d.entity_id = any(${[...entityIds]}::uuid[])`.execute(sqlFor<SearchDatabase>(tx));
  return new Map(rows.map((row) => [row.entity_id, row.snippet_source]));
}

// How much of the capture already reads inside each shown note. Its own transaction, because a statement that hits
// the deadline aborts the transaction it runs in.
export async function trigramScores(
  uow: OwnerUnitOfWork,
  scope: OwnerScope,
  input: { text: string; entityIds: readonly string[]; timeoutMs: number },
): Promise<Map<string, number>> {
  return uow.read(scope, async (tx) => {
    const db = sqlFor<SearchDatabase>(tx);
    await sql`select set_config('statement_timeout', ${`${input.timeoutMs}ms`}, true)`.execute(db);
    const { rows } = await sql<{ entity_id: string; trigram: number }>`
      select
        d.entity_id,
        word_similarity(
          lower(public.f_unaccent(${input.text})),
          lower(public.f_unaccent(d.title || ' ' || left(d.body_text, ${RELATED_BODY_CHARS})))
        )::double precision as trigram
      from public.search_documents d
      where d.entity_id = any(${[...input.entityIds]}::uuid[])`.execute(db);
    return new Map(rows.map((row) => [row.entity_id, row.trigram]));
  });
}

import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { ValidationError } from '@archlin/kernel';
import type { KindLookup, ReadTx } from '@archlin/kernel';
import { sql } from 'kysely';
import type { RawBuilder } from 'kysely';
import type { SearchInput } from '../../contracts';
import type { TsQueries } from './query-parser';

export interface ResolvedFilters {
  kinds: string[];
  spaceIds: string[] | null;
  noteTypeIds: string[] | null;
  tagIds: string[] | null;
  updatedFrom: Date | null;
  updatedBefore: Date | null;
}

export const DEFAULT_TIMEZONE = 'Asia/Jakarta';

export async function resolveFilters(
  tx: ReadTx,
  input: Pick<SearchInput, 'scope' | 'filters'>,
  registry: KindLookup,
): Promise<ResolvedFilters> {
  const searchable = new Set(registry.searchableKinds);
  let kinds: string[];
  if (input.scope === 'all') {
    kinds = [...registry.searchableKinds];
  } else {
    for (const kind of input.scope) {
      if (!searchable.has(kind)) {
        throw new ValidationError('unknown_scope', 'Lingkup pencarian tidak dikenali');
      }
    }
    kinds = [...new Set(input.scope)];
  }

  const { spaceIds, noteTypeIds, tagIds, from, to } = input.filters;
  if (from !== undefined && to !== undefined && from > to) {
    throw new ValidationError('invalid_date_range', 'Rentang tanggal tidak valid');
  }

  let updatedFrom: Date | null = null;
  let updatedBefore: Date | null = null;
  if (from !== undefined || to !== undefined) {
    const { rows } = await sql<{ updated_from: Date | null; updated_before: Date | null }>`
      select
        case when ${from ?? null}::date is null then null
             else ((${from ?? null}::date)::timestamp at time zone tz) end as updated_from,
        case when ${to ?? null}::date is null then null
             else (((${to ?? null}::date) + 1)::timestamp at time zone tz) end as updated_before
      from (
        select coalesce(
          (select timezone from public.user_settings where owner_id = ${ownerOf(tx)}::uuid),
          ${DEFAULT_TIMEZONE}
        ) as tz
      ) as owner_tz`.execute(sqlFor(tx));
    const row = rows[0];
    updatedFrom = row?.updated_from ?? null;
    updatedBefore = row?.updated_before ?? null;
  }

  return {
    kinds,
    spaceIds: spaceIds !== undefined && spaceIds.length > 0 ? [...spaceIds] : null,
    noteTypeIds: noteTypeIds !== undefined && noteTypeIds.length > 0 ? [...noteTypeIds] : null,
    tagIds: tagIds !== undefined && tagIds.length > 0 ? [...tagIds] : null,
    updatedFrom,
    updatedBefore,
  };
}

// Applies the shared candidate filter over aliases d (search_documents), e (entities), and s (spaces).
export function candidateFilter(filters: ResolvedFilters, ts: TsQueries): RawBuilder<boolean> {
  const clauses: RawBuilder<boolean>[] = [
    sql<boolean>`e.deleted_at is null`,
    sql<boolean>`e.kind = any(${filters.kinds}::text[])`,
  ];

  // Archived spaces stay hidden unless the caller asked for them by id.
  if (filters.spaceIds === null) {
    clauses.push(sql<boolean>`s.archived_at is null`);
  } else {
    clauses.push(sql<boolean>`e.space_id = any(${filters.spaceIds}::uuid[])`);
  }

  if (filters.noteTypeIds !== null) {
    clauses.push(sql<boolean>`d.facets->>'noteTypeId' = any(${filters.noteTypeIds}::text[])`);
  }
  if (filters.tagIds !== null) {
    clauses.push(sql<boolean>`d.facets->'tagIds' ?| ${filters.tagIds}::text[]`);
  }
  if (filters.updatedFrom !== null) {
    clauses.push(sql<boolean>`e.updated_at >= ${filters.updatedFrom}::timestamptz`);
  }
  if (filters.updatedBefore !== null) {
    clauses.push(sql<boolean>`e.updated_at < ${filters.updatedBefore}::timestamptz`);
  }
  if (ts.excluded !== null) {
    clauses.push(sql<boolean>`not d.tsv @@ to_tsquery('simple', public.f_unaccent(${ts.excluded}))`);
  }
  if (ts.phrase !== null) {
    clauses.push(sql<boolean>`d.tsv @@ to_tsquery('simple', public.f_unaccent(${ts.phrase}))`);
  }

  return sql<boolean>`(${sql.join(clauses, sql` and `)})`;
}

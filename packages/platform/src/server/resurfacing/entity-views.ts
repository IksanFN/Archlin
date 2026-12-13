import { sqlFor } from '@archlin/db/scoped';
import type { ReadTx } from '@archlin/kernel';
import { sql } from 'kysely';
import type { BriefingEntityView } from '../../contracts';

// Live entities only, so a caller drops whatever is missing from the map.
export async function hydrateEntityViews(
  tx: ReadTx,
  entityIds: readonly string[],
): Promise<Map<string, BriefingEntityView>> {
  if (entityIds.length === 0) return new Map();
  const { rows } = await sql<{
    id: string;
    kind: string;
    title: string;
    icon: string | null;
    space_slug: string;
    space_name: string;
    summary: string | null;
  }>`
    select e.id, e.kind, e.title, e.icon, s.slug as space_slug, s.name as space_name, d.summary
    from public.entities e
    join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
    left join public.search_documents d on d.owner_id = e.owner_id and d.entity_id = e.id
    where e.id = any(${entityIds}::uuid[]) and e.deleted_at is null`.execute(sqlFor(tx));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        kind: row.kind,
        title: row.title,
        icon: row.icon,
        spaceSlug: row.space_slug,
        spaceName: row.space_name,
        summary: row.summary,
      },
    ]),
  );
}

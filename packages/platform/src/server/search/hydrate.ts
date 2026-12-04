import { sqlFor } from '@archlin/db/scoped';
import type { ReadTx } from '@archlin/kernel';
import { sql } from 'kysely';
import { MAX_TREE_DEPTH } from '../../contracts';
import type { Breadcrumb, SearchHit, SearchReason, SnippetPart } from '../../contracts';

interface HitInput {
  entityId: string;
  score: number;
  reasons: SearchReason[];
  snippet: SnippetPart[];
}

interface EntityRow {
  id: string;
  kind: string;
  title: string;
  icon: string | null;
  parent_id: string | null;
  space_slug: string;
  space_name: string;
}

interface AncestorRow {
  hit_id: string;
  id: string;
  title: string;
  icon: string | null;
}

// Hits whose entity is no longer alive are dropped; the rest keep the order they came in.
export async function hydrateHits(tx: ReadTx, hits: readonly HitInput[]): Promise<SearchHit[]> {
  if (hits.length === 0) return [];
  const db = sqlFor(tx);
  const entityIds = hits.map((hit) => hit.entityId);

  const { rows: entities } = await sql<EntityRow>`
    select e.id, e.kind, e.title, e.icon, e.parent_id, s.slug as space_slug, s.name as space_name
    from public.entities e
    inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
    where e.id = any(${entityIds}::uuid[]) and e.deleted_at is null`.execute(db);
  const byId = new Map(entities.map((row) => [row.id, row]));

  const { rows: ancestors } = await sql<AncestorRow>`
    with recursive walk as (
      select e.id as hit_id, p.id, p.title, p.icon, p.parent_id, 0 as n
      from public.entities e
      inner join public.entities p on p.owner_id = e.owner_id and p.id = e.parent_id
      where e.id = any(${entityIds}::uuid[]) and e.deleted_at is null
      union all
      select w.hit_id, p.id, p.title, p.icon, p.parent_id, w.n + 1
      from walk w
      inner join public.entities p on p.id = w.parent_id
      where w.n < ${MAX_TREE_DEPTH + 8}
    )
    select hit_id, id, title, icon from walk order by hit_id, n desc`.execute(db);
  const breadcrumbsOf = new Map<string, Breadcrumb[]>();
  for (const row of ancestors) {
    const trail = breadcrumbsOf.get(row.hit_id) ?? [];
    trail.push({ id: row.id, title: row.title, icon: row.icon });
    breadcrumbsOf.set(row.hit_id, trail);
  }

  const hydrated: SearchHit[] = [];
  for (const hit of hits) {
    const row = byId.get(hit.entityId);
    if (row === undefined) continue;
    hydrated.push({
      entityId: row.id,
      kind: row.kind,
      title: row.title,
      icon: row.icon,
      parentId: row.parent_id,
      spaceSlug: row.space_slug,
      spaceName: row.space_name,
      breadcrumbs: breadcrumbsOf.get(row.id) ?? [],
      snippet: hit.snippet,
      reasons: hit.reasons,
      score: hit.score,
    });
  }
  return hydrated;
}

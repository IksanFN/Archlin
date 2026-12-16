import { sqlFor } from '@archlin/db/scoped';
import { defineContextSource } from '@archlin/kernel';
import type { ContextSource } from '@archlin/kernel';
import { sql } from 'kysely';
import { BACKLINK_REASONS } from '../../resurfacing/copy';

export const BACKLINK_SCORE = 2;

export function createBacklinkSource(): ContextSource {
  return defineContextSource({
    id: 'platform.backlink',

    async related(subject, tx) {
      const id = subject.entity?.id;
      if (id === undefined) return [];
      // Resolved links only. Grouped, because a page may link to another more than once.
      const { rows } = await sql<{ entity_id: string; direction: keyof typeof BACKLINK_REASONS }>`
        select l.source_id as entity_id, 'inbound' as direction
        from public.links l
        join public.entities e on e.owner_id = l.owner_id and e.id = l.source_id and e.deleted_at is null
        where l.target_id = ${id} and l.source_id <> ${id}
        group by l.source_id
        union all
        select l.target_id, 'outbound'
        from public.links l
        join public.entities e on e.owner_id = l.owner_id and e.id = l.target_id and e.deleted_at is null
        where l.source_id = ${id} and l.target_id <> ${id}
        group by l.target_id
        order by direction, entity_id`.execute(sqlFor(tx));
      return rows.map((row) => ({
        entityId: row.entity_id,
        reason: BACKLINK_REASONS[row.direction],
        score: BACKLINK_SCORE,
        severity: 'info' as const,
      }));
    },
  });
}

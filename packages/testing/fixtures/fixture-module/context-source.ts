import { sqlFor } from '@archlin/db/scoped';
import { defineContextSource } from '@archlin/kernel';
import type { ContextSource } from '@archlin/kernel';
import { sql } from 'kysely';

// A module's own idea of "related": it reaches the panel through the registry alone, as its strategy does (S5).
export const fixtureSameSpaceSource: ContextSource = defineContextSource({
  id: 'fixture.sameSpace',
  async related(subject, tx) {
    if (subject.spaceId === null) return [];
    const { rows } = await sql<{ id: string }>`
      select id from public.entities
      where space_id = ${subject.spaceId} and kind = 'fixture.item' and deleted_at is null
        and id is distinct from ${subject.entity?.id ?? null}::uuid
      order by id`.execute(sqlFor(tx));
    return rows.map((row) => ({ entityId: row.id, reason: 'Satu space (fixture)', score: 1, severity: 'info' as const }));
  },
});

import { sqlFor } from '@archlin/db/scoped';
import { defineResurfacingStrategy } from '@archlin/kernel';
import type { ResurfacingStrategy } from '@archlin/kernel';
import { sql } from 'kysely';
import { DAILY_REASON } from '../copy';
import { PLATFORM_SECTION_IDS } from '../sections';
import { actionsFor, scheduleIdOf, unknownAction } from './items';

const ID = 'platform.dailyPin';

export function createDailyPinStrategy(): ResurfacingStrategy {
  return defineResurfacingStrategy({
    id: ID,
    sections: [PLATFORM_SECTION_IDS.pinned],

    async collect(ctx, tx) {
      const { rows } = await sql<{ id: string; entity_id: string; kind: string; notify: boolean }>`
        select s.id, s.entity_id, e.kind, s.notify
        from public.review_schedules s
        join public.entities e on e.owner_id = s.owner_id and e.id = s.entity_id and e.deleted_at is null
        where s.mode = 'daily' and s.status = 'active' and s.due_on <= ${ctx.today}
          and s.acknowledged_on is distinct from ${ctx.today}::date
        order by s.id`.execute(sqlFor(tx));
      return rows.map((row) => ({
        key: `daily:${row.id}:${ctx.today}`,
        strategyId: ID,
        entity: { id: row.entity_id, kind: row.kind },
        section: PLATFORM_SECTION_IDS.pinned,
        reason: DAILY_REASON,
        priority: 0,
        actions: actionsFor('read'),
        notify: row.notify ? 'digest' : 'none',
      }));
    },

    async act(item, actionId, ctx, tx) {
      if (actionId !== 'read') throw unknownAction();
      await sql`
        update public.review_schedules set acknowledged_on = ${ctx.today}::date, updated_at = ${ctx.now}
        where id = ${scheduleIdOf(item)} and acknowledged_on is distinct from ${ctx.today}::date`.execute(sqlFor(tx));
    },
  });
}

import { sqlFor } from '@archlin/db/scoped';
import { defineResurfacingStrategy } from '@archlin/kernel';
import type { ResurfacingStrategy } from '@archlin/kernel';
import { sql } from 'kysely';
import { daysBetween, localDate } from '../../../contracts';
import type { ReviewGrade } from '../../../contracts';
import { spacedReason } from '../copy';
import { nextStep, reviewDueOn } from '../ladder';
import { PLATFORM_SECTION_IDS } from '../sections';
import { actionsFor, scheduleIdOf, unknownAction } from './items';

const ID = 'platform.spacedReview';

const isGrade = (actionId: string): actionId is ReviewGrade =>
  actionId === 'remember' || actionId === 'fuzzy' || actionId === 'forgot';

export function createSpacedReviewStrategy(): ResurfacingStrategy {
  return defineResurfacingStrategy({
    id: ID,
    sections: [PLATFORM_SECTION_IDS.review],

    async collect(ctx, tx) {
      const { rows } = await sql<{
        id: string;
        entity_id: string;
        kind: string;
        step: number;
        due_on: string;
        last_reviewed_at: Date | null;
        notify: boolean;
      }>`
        select s.id, s.entity_id, e.kind, s.step, s.due_on::text as due_on, s.last_reviewed_at, s.notify
        from public.review_schedules s
        join public.entities e on e.owner_id = s.owner_id and e.id = s.entity_id and e.deleted_at is null
        where s.mode = 'spaced' and s.status = 'active' and s.due_on <= ${ctx.today}
        order by s.id`.execute(sqlFor(tx));
      return rows.map((row) => ({
        key: `spaced:${row.id}:${ctx.today}`,
        strategyId: ID,
        entity: { id: row.entity_id, kind: row.kind },
        section: PLATFORM_SECTION_IDS.review,
        reason: spacedReason({
          step: row.step,
          today: ctx.today,
          lastReviewedOn: row.last_reviewed_at === null ? null : localDate(row.last_reviewed_at, ctx.timezone),
        }),
        priority: daysBetween(row.due_on, ctx.today),
        actions: actionsFor('remember', 'fuzzy', 'forgot'),
        notify: row.notify ? 'digest' : 'none',
      }));
    },

    async act(item, actionId, ctx, tx) {
      if (!isGrade(actionId)) throw unknownAction();
      const id = scheduleIdOf(item);
      // Locked and still due, so a second grade waits for the first and then finds nothing to move.
      const { rows } = await sql<{ step: number }>`
        select step from public.review_schedules where id = ${id} and due_on <= ${ctx.today} for update`.execute(
        sqlFor(tx),
      );
      const current = rows[0];
      if (!current) return;
      const step = nextStep(current.step, actionId);
      await sql`
        update public.review_schedules
        set step = ${step}, due_on = ${reviewDueOn(ctx.today, step)}::date, last_reviewed_at = ${ctx.now},
            updated_at = ${ctx.now}
        where id = ${id}`.execute(sqlFor(tx));
    },
  });
}

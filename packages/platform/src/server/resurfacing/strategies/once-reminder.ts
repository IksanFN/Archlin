import { sqlFor } from '@archlin/db/scoped';
import { defineResurfacingStrategy } from '@archlin/kernel';
import type { ResurfacingStrategy } from '@archlin/kernel';
import { sql } from 'kysely';
import { addDays, daysBetween, normalizeTime } from '../../../contracts';
import { onceReason } from '../copy';
import { PLATFORM_SECTION_IDS } from '../sections';
import { actionsFor, scheduleIdOf, unknownAction } from './items';

const ID = 'platform.onceReminder';
const SNOOZE_DAYS: Readonly<Record<string, number>> = { snoozeDay: 1, snoozeWeek: 7 };

export function createOnceReminderStrategy(): ResurfacingStrategy {
  return defineResurfacingStrategy({
    id: ID,
    sections: [PLATFORM_SECTION_IDS.reminders],

    async collect(ctx, tx) {
      const { rows } = await sql<{
        id: string;
        entity_id: string;
        kind: string;
        due_on: string;
        remind_at_time: string | null;
        notify: boolean;
      }>`
        select s.id, s.entity_id, e.kind, s.due_on::text as due_on, s.remind_at_time::text as remind_at_time, s.notify
        from public.review_schedules s
        join public.entities e on e.owner_id = s.owner_id and e.id = s.entity_id and e.deleted_at is null
        where s.mode = 'once' and s.status = 'active' and s.origin <> 'rediscover_mute' and s.due_on <= ${ctx.today}
        order by s.id`.execute(sqlFor(tx));
      return rows.map((row) => {
        const remindAt = row.remind_at_time === null ? null : normalizeTime(row.remind_at_time);
        return {
          key: `once:${row.id}:${row.due_on}`,
          strategyId: ID,
          entity: { id: row.entity_id, kind: row.kind },
          section: PLATFORM_SECTION_IDS.reminders,
          reason: onceReason({ today: ctx.today, dueOn: row.due_on, remindAt }),
          priority: daysBetween(row.due_on, ctx.today),
          actions: actionsFor('done', 'snoozeDay', 'snoozeWeek'),
          // A timed reminder sends its own notification, so the digest does not count it again.
          notify: row.notify && remindAt === null ? 'digest' : 'none',
        };
      });
    },

    async act(item, actionId, ctx, tx) {
      const days = SNOOZE_DAYS[actionId];
      if (actionId !== 'done' && days === undefined) throw unknownAction();
      const change =
        days === undefined ? sql`status = 'done'` : sql`due_on = ${addDays(ctx.today, days)}::date`;
      // The condition makes a repeat a no-op: a closed or snoozed reminder no longer matches.
      await sql`
        update public.review_schedules set ${change}, updated_at = ${ctx.now}
        where id = ${scheduleIdOf(item)} and status = 'active' and due_on <= ${ctx.today}`.execute(sqlFor(tx));
    },
  });
}

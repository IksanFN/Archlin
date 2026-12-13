import { sqlFor } from '@archlin/db/scoped';
import type { Clock, Ids, Logger, OwnerScope, OwnerUnitOfWork } from '@archlin/kernel';
import { sql } from 'kysely';
import { localDate, localTime, quietDeferral } from '../../contracts';
import type { PeriodicTask } from '../tasks';
import { NOTIFICATION_COPY, NOTIFICATION_TTL_SECONDS } from './copy';
import { createIntent } from './intents';
import { createNotificationSettingsService } from './settings-service';

export const TIMED_REMINDER_INTERVAL_MS = 60_000;

interface ReminderDeps {
  uow: OwnerUnitOfWork;
  clock: Clock;
  ids: Ids;
  logger: Logger;
}

// Queues every timed reminder that has come due and has no intent yet, so one missed while the worker was down is
// sent late rather than never.
export async function runTimedReminders(deps: ReminderDeps, scope: OwnerScope): Promise<number> {
  const count = await deps.uow.write(scope, async (tx) => {
    const { timezone, quietStart, quietEnd } = await createNotificationSettingsService(deps).get(tx);
    const now = deps.clock.now();
    const today = localDate(now, timezone);
    const { rows } = await sql<{ id: string; entity_id: string; due_on: string }>`
      select s.id, s.entity_id, s.due_on::text as due_on
      from public.review_schedules s
      join public.entities e on e.owner_id = s.owner_id and e.id = s.entity_id and e.deleted_at is null
      where s.mode = 'once' and s.status = 'active' and s.origin <> 'rediscover_mute' and s.notify
        and s.remind_at_time is not null
        and (s.due_on < ${today} or (s.due_on = ${today} and s.remind_at_time <= ${localTime(now, timezone)}::time))
        and not exists (
          select 1 from public.notification_intents i
          where i.owner_id = s.owner_id and i.item_key = 'once:' || s.id::text || ':' || to_char(s.due_on, 'YYYY-MM-DD'))
      order by s.due_on, s.id`.execute(sqlFor(tx));

    const deliverAfter = quietDeferral(now, timezone, { start: quietStart, end: quietEnd });
    let queued = 0;
    for (const row of rows) {
      const { created } = await createIntent(
        tx,
        {
          itemKey: `once:${row.id}:${row.due_on}`,
          kind: 'reminder',
          title: NOTIFICATION_COPY.reminderTitle,
          body: NOTIFICATION_COPY.reminderBody,
          url: `/n/${row.entity_id}`,
          ttlSeconds: NOTIFICATION_TTL_SECONDS.reminder,
          deliverAfter,
          channels: ['webpush', 'email'],
        },
        deps,
      );
      if (created) queued += 1;
    }
    return queued;
  });
  if (count > 0) deps.logger.info({ count }, 'timed reminders queued');
  return count;
}

export function createTimedReminderTask(deps: ReminderDeps): PeriodicTask {
  return {
    id: 'platform.timedReminders',
    intervalMs: TIMED_REMINDER_INTERVAL_MS,
    async run(scope) {
      await runTimedReminders(deps, scope);
    },
  };
}

import { sqlFor } from '@archlin/db/scoped';
import type { Clock, Logger, OwnerUnitOfWork } from '@archlin/kernel';
import { sql } from 'kysely';
import { addDays } from '../../contracts';
import { ownerContext } from '../resurfacing/owner-context';
import type { PeriodicTask } from '../tasks';

export const NOTIFICATION_RETENTION_DAYS = 90;
export const BRIEFING_ACTION_RETENTION_DAYS = 30;
export const NOTIFICATION_MAINTENANCE_INTERVAL_MS = 3_600_000;

const DAY_MS = 86_400_000;

export function createNotificationMaintenanceTask(deps: { uow: OwnerUnitOfWork; clock: Clock; logger: Logger }): PeriodicTask {
  return {
    id: 'platform.notificationMaintenance',
    intervalMs: NOTIFICATION_MAINTENANCE_INTERVAL_MS,
    async run(scope) {
      const removed = await deps.uow.write(scope, async (tx) => {
        const db = sqlFor(tx);
        const { today, now } = await ownerContext(tx, deps.clock);
        const cutoff = new Date(now.getTime() - NOTIFICATION_RETENTION_DAYS * DAY_MS);
        // A reminder still waiting keeps its intent: that row is what stops it from being sent again.
        const intents = await sql`
          delete from public.notification_intents i
          where i.created_at < ${cutoff}
            and not (i.kind = 'reminder' and exists (
              select 1 from public.review_schedules r
              where r.status = 'active' and r.mode = 'once'
                and i.item_key = 'once:' || r.id::text || ':' || to_char(r.due_on, 'YYYY-MM-DD')))
          returning 1`.execute(db);
        const actions = await sql`
          delete from public.briefing_actions
          where day < ${addDays(today, -BRIEFING_ACTION_RETENTION_DAYS)}
          returning 1`.execute(db);
        return { intents: intents.rows.length, actions: actions.rows.length };
      });
      if (removed.intents + removed.actions > 0) deps.logger.info(removed, 'notification history pruned');
    },
  };
}

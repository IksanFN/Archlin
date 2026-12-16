import { sqlFor } from '@archlin/db/scoped';
import type { Clock, Ids, Logger, OwnerScope, OwnerUnitOfWork } from '@archlin/kernel';
import { sql } from 'kysely';
import { isWeekend, localDate, localTime, quietDeferral } from '../../contracts';
import type { BriefingService } from '../resurfacing/briefing-service';
import type { PeriodicTask } from '../tasks';
import { digestBody, NOTIFICATION_COPY, NOTIFICATION_TTL_SECONDS } from './copy';
import { createIntent } from './intents';
import { createNotificationSettingsService } from './settings-service';

export const DIGEST_INTERVAL_MS = 60_000;
// A change of timezone can start a new calendar day within hours of the last digest.
export const DIGEST_REPEAT_GUARD_MS = 43_200_000;

export type DigestRun = 'queued' | 'not_yet' | 'weekend' | 'exists' | 'recent' | 'empty';

export interface DigestDeps {
  uow: OwnerUnitOfWork;
  clock: Clock;
  ids: Ids;
  logger: Logger;
  briefing: Pick<BriefingService, 'digestCounts'>;
}

interface Due {
  itemKey: string;
  deliverAfter: Date;
}

// Whether today's digest is still to be decided, and if so under which key.
function dueDigest(deps: DigestDeps, scope: OwnerScope): Promise<DigestRun | Due> {
  return deps.uow.read(scope, async (tx): Promise<DigestRun | Due> => {
    const { timezone, digestTime, quietStart, quietEnd, skipWeekends } = await createNotificationSettingsService(deps).get(tx);
    const now = deps.clock.now();
    const today = localDate(now, timezone);
    if (localTime(now, timezone) < digestTime) return 'not_yet';
    if (skipWeekends && isWeekend(today)) return 'weekend';
    const itemKey = `digest:${today}`;
    const since = new Date(now.getTime() - DIGEST_REPEAT_GUARD_MS);
    const { rows } = await sql<{ same_day: boolean }>`
      select item_key = ${itemKey} as same_day from public.notification_intents
      where item_key = ${itemKey} or (kind = 'digest' and created_at > ${since})
      order by same_day desc limit 1`.execute(sqlFor(tx));
    if (rows[0]) return rows[0].same_day ? 'exists' : 'recent';
    return { itemKey, deliverAfter: quietDeferral(now, timezone, { start: quietStart, end: quietEnd }) };
  });
}

export async function runDigest(deps: DigestDeps, scope: OwnerScope): Promise<DigestRun> {
  const due = await dueDigest(deps, scope);
  if (typeof due === 'string') return due;
  const counts = await deps.briefing.digestCounts(scope);
  const empty = counts.total === 0;
  // An empty day is recorded too, with no channel: the digest is decided once a day, not whenever something turns up.
  const { created, targets } = await deps.uow.write(scope, (tx) =>
    createIntent(
      tx,
      {
        ...due,
        kind: 'digest',
        title: NOTIFICATION_COPY.digestTitle,
        body: empty ? NOTIFICATION_COPY.emptyDigestBody : digestBody(counts),
        url: '/',
        ttlSeconds: NOTIFICATION_TTL_SECONDS.digest,
        channels: empty ? [] : ['webpush', 'email'],
      },
      deps,
    ),
  );
  if (!created) return 'exists';
  if (empty) return 'empty';
  deps.logger.info({ targets }, 'digest queued');
  return 'queued';
}

export function createDigestTask(deps: DigestDeps): PeriodicTask {
  return {
    id: 'platform.digest',
    intervalMs: DIGEST_INTERVAL_MS,
    async run(scope) {
      await runDigest(deps, scope);
    },
  };
}

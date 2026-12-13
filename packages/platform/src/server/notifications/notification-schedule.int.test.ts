import { buildRegistry } from '@archlin/kernel';
import { fixtureModule } from '@archlin/testing/fixture-module';
import { createNotificationHarness, wib } from '@archlin/testing/notifications';
import type { NotificationHarness } from '@archlin/testing/notifications';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays } from '../../contracts';
import { PLATFORM_EVENTS } from '../platform-events';
import { createBriefingService } from '../resurfacing/briefing-service';
import { runDigest } from './digest-task';
import { runTimedReminders } from './timed-reminder-task';

let h: NotificationHarness;

// One worker tick: both deciders, then the dispatcher.
const tick = async (): Promise<void> => {
  const briefing = createBriefingService({ ...h.briefingDeps, registry: buildRegistry([fixtureModule], PLATFORM_EVENTS) });
  await runDigest({ ...h.deps, briefing }, h.scope());
  await runTimedReminders(h.deps, h.scope());
  await h.dispatch();
};

beforeAll(async () => {
  h = await createNotificationHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.reset();
  await h.subscribe('a');
  await h.subscribe('b');
});

describe('fourteen days of notifications', () => {
  it('at 07:29, 07:30, 07:31, 12:00 and 23:59 send exactly one digest per day to each device', async () => {
    await h.pin('Harian');
    for (let day = 0; day < 14; day += 1) {
      for (const time of ['07:29', '07:30', '07:31', '12:00', '23:59']) {
        h.clock.set(wib(addDays('2026-12-11', day), time));
        await tick();
      }
    }

    const keys = await h.asMigrator<{ item_key: string }>('select item_key from public.notification_intents order by item_key');
    expect(keys.map((row) => row.item_key)).toEqual(Array.from({ length: 14 }, (_, day) => `digest:${addDays('2026-12-11', day)}`));
    expect(await h.asMigrator('select status, count(*)::int as n from public.delivery_log group by status')).toEqual([
      { status: 'sent', n: 28 },
    ]);
    expect(h.webpush.sent).toHaveLength(28);
  });

  it('after two days of downtime an overdue timed reminder is sent once and only today\'s digest goes out', async () => {
    await h.pin('Harian');
    await h.remind('Terlewat', '2026-12-11', '09:00');

    for (const time of ['10:00', '10:01', '12:00']) {
      h.clock.set(wib('2026-12-13', time));
      await tick();
    }

    const sent = h.webpush.sent.map(({ message }) => message.itemKey.replace(/:[0-9a-f-]{36}:/, ':'));
    expect(sent.sort()).toEqual(['digest:2026-12-13', 'digest:2026-12-13', 'once:2026-12-11', 'once:2026-12-11']);
  });
});

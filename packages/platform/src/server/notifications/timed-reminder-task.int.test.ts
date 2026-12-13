import { createNotificationHarness, wib } from '@archlin/testing/notifications';
import type { NotificationHarness } from '@archlin/testing/notifications';
import { buildRegistry } from '@archlin/kernel';
import { fixtureModule } from '@archlin/testing/fixture-module';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PLATFORM_EVENTS } from '../platform-events';
import { createBriefingService } from '../resurfacing/briefing-service';
import { createTimedReminderTask, runTimedReminders } from './timed-reminder-task';

const SENTINEL = 'SENTINEL-judul-pengingat';
let h: NotificationHarness;

const tick = async (): Promise<number> => {
  const queued = await runTimedReminders(h.deps, h.scope());
  await h.dispatch();
  return queued;
};

const at = (day: string, time: string): void => h.clock.set(wib(day, time));

beforeAll(async () => {
  h = await createNotificationHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.reset();
  await h.subscribe('a');
});

describe('runTimedReminders', () => {
  it('sends a reminder at its time on its day, once', async () => {
    const page = await h.remind(SENTINEL, '2026-12-11', '09:00');
    at('2026-12-11', '08:59');
    expect(await tick()).toBe(0);

    at('2026-12-11', '09:00');
    expect(await tick()).toBe(1);
    at('2026-12-11', '09:01');
    expect(await tick()).toBe(0);

    expect(h.webpush.sent.map(({ message }) => message)).toEqual([
      expect.objectContaining({ title: 'Pengingat', body: '1 catatan menunggu', url: `/n/${page}`, ttlSeconds: 21_600 }),
    ]);
    expect(JSON.stringify(h.webpush.sent.map(({ message }) => message))).not.toContain(SENTINEL);
  });

  it('a reminder at 23:00 inside quiet hours is delivered at 07:00 the next day', async () => {
    await h.remind('Malam', '2026-12-11', '23:00');
    at('2026-12-11', '23:00');
    expect(await tick()).toBe(1);
    at('2026-12-12', '06:59');
    await tick();
    expect(h.webpush.sent).toEqual([]);
    at('2026-12-12', '07:00');
    expect(await tick()).toBe(0);
    expect(h.webpush.sent).toHaveLength(1);
  });

  it('a snoozed timed reminder fires again on its new day', async () => {
    await h.remind('Tunda', '2026-12-11', '09:00');
    at('2026-12-11', '09:00');
    await tick();
    const briefing = createBriefingService({ ...h.briefingDeps, registry: buildRegistry([fixtureModule], PLATFORM_EVENTS) });
    const [entry] = (await briefing.get(h.scope())).entries;
    if (!entry) throw new Error('the reminder is not in the briefing');
    await briefing.act(h.scope(), { strategyId: entry.strategyId, itemKey: entry.key, actionId: 'snoozeDay' });

    at('2026-12-12', '08:59');
    expect(await tick()).toBe(0);
    at('2026-12-12', '09:00');
    expect(await tick()).toBe(1);
    expect(new Set(h.webpush.sent.map(({ message }) => message.itemKey)).size).toBe(2);
  });

  it('a reminder of a page in the Trash, with notify off, done or without a time is not sent', async () => {
    const trashed = await h.remind('Sampah', '2026-12-11', '09:00');
    const muted = await h.remind('Senyap', '2026-12-11', '09:00');
    const done = await h.remind('Selesai', '2026-12-11', '09:00');
    const untimed = await h.page('Tanpa jam');
    await h.uow.write(h.scope(), (tx) =>
      h.schedules.setReminder(tx, { entityId: untimed, choice: 'once', date: '2026-12-11', time: null }),
    );
    await h.asMigrator('update public.entities set deleted_at = now(), deleted_root_id = id where id = $1', [trashed]);
    await h.asMigrator('update public.review_schedules set notify = false where entity_id = $1', [muted]);
    await h.asMigrator(`update public.review_schedules set status = 'done' where entity_id = $1`, [done]);

    at('2026-12-11', '12:00');
    expect(await tick()).toBe(0);
    expect(h.webpush.sent).toEqual([]);
  });

  it('does not send a queued reminder that was finished, moved or trashed while quiet hours held it', async () => {
    const finished = await h.remind('Selesai', '2026-12-11', '23:00');
    const moved = await h.remind('Tunda', '2026-12-11', '23:00');
    const trashed = await h.remind('Sampah', '2026-12-11', '23:00');
    const kept = await h.remind('Tetap', '2026-12-11', '23:00');
    at('2026-12-11', '23:00');
    expect(await tick()).toBe(4);

    await h.asMigrator(`update public.review_schedules set status = 'done' where entity_id = $1`, [finished]);
    await h.asMigrator(`update public.review_schedules set due_on = '2026-12-20' where entity_id = $1`, [moved]);
    await h.asMigrator('update public.entities set deleted_at = now(), deleted_root_id = id where id = $1', [trashed]);
    at('2026-12-12', '07:00');
    await h.dispatch();
    expect(h.webpush.sent.map(({ message }) => message.url)).toEqual([`/n/${kept}`]);

    // Back from the Trash, its reminder is still waiting to be delivered.
    await h.asMigrator('update public.entities set deleted_at = null, deleted_root_id = null where id = $1', [trashed]);
    await h.dispatch();
    expect(h.webpush.sent.map(({ message }) => message.url)).toEqual([`/n/${kept}`, `/n/${trashed}`]);
  });

  it('runs as the worker task every minute', async () => {
    await h.remind('Tugas', '2026-12-11', '09:00');
    at('2026-12-11', '09:00');
    const task = createTimedReminderTask(h.deps);
    expect(task).toMatchObject({ id: 'platform.timedReminders', intervalMs: 60_000 });
    await task.run(h.scope(), new AbortController().signal);
    expect(await h.asMigrator('select kind from public.notification_intents')).toEqual([{ kind: 'reminder' }]);
  });
});

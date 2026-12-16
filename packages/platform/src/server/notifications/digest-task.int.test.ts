import { buildRegistry, defineModule, defineResurfacingStrategy } from '@archlin/kernel';
import type { ModuleDraft } from '@archlin/kernel';
import { fixtureModule } from '@archlin/testing/fixture-module';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBriefingService } from '../resurfacing/briefing-service';
import { PLATFORM_EVENTS } from '../platform-events';
import { createDigestTask, runDigest } from './digest-task';
import type { DigestRun } from './digest-task';
import { createNotificationHarness, wib } from '@archlin/testing/notifications';
import type { NotificationHarness } from '@archlin/testing/notifications';

const SENTINEL = 'SENTINEL-judul-halaman';
let h: NotificationHarness;

const serviceWith = (modules: ModuleDraft[] = []) =>
  createBriefingService({ ...h.briefingDeps, registry: buildRegistry([fixtureModule, ...modules], PLATFORM_EVENTS) });

const digest = (modules: ModuleDraft[] = []): Promise<DigestRun> => runDigest({ ...h.deps, briefing: serviceWith(modules) }, h.scope());

// One worker tick: decide, then send what is due.
const tick = async (): Promise<DigestRun> => {
  const run = await digest();
  await h.dispatch();
  return run;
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

describe('runDigest', () => {
  it('sends nothing before 07:30, one digest at 07:30, and nothing more that day', async () => {
    await h.pin('Catatan');
    h.clock.set(wib('2026-12-11', '07:29'));
    expect(await tick()).toBe('not_yet');
    expect(h.webpush.sent).toEqual([]);

    h.clock.set(wib('2026-12-11', '07:30'));
    expect(await tick()).toBe('queued');
    expect(h.webpush.sent.map(({ message }) => message)).toEqual(
      Array(2).fill({
        title: 'Hari ini',
        body: '1 wajib dibaca',
        url: '/',
        tag: 'digest:2026-12-11',
        itemKey: 'digest:2026-12-11',
        ttlSeconds: 43_200,
      }),
    );

    for (const time of ['07:31', '12:00', '23:59']) {
      h.clock.set(wib('2026-12-11', time));
      expect(await tick(), time).toBe('exists');
    }
    expect(h.webpush.sent).toHaveLength(2);
  });

  it('sends the digest to email as well when the owner turned it on', async () => {
    await h.configure({ channels: ['webpush', 'email'], emailTo: 'pemilik@example.com' });
    await h.pin('Catatan');
    h.clock.set(wib('2026-12-11', '07:30'));
    expect(await tick()).toBe('queued');
    expect(h.email.sent.map(({ target }) => target)).toEqual([{ channel: 'email', id: 'email', to: 'pemilik@example.com' }]);
  });

  it('skips Saturday and Sunday when asked', async () => {
    await h.configure({ skipWeekends: true });
    await h.pin('Catatan');
    for (const day of ['2026-12-12', '2026-12-13']) {
      h.clock.set(wib(day, '08:00'));
      expect(await tick(), day).toBe('weekend');
    }
    h.clock.set(wib('2026-12-14', '08:00'));
    expect(await tick()).toBe('queued');
    expect(h.webpush.sent).toHaveLength(2);
  });

  it('sends nothing when only Mungkin kamu lupa or timed reminders are due, and does not decide again that day', async () => {
    await h.forgotten('Terlupa');
    await h.remind('Berjam', '2026-12-11', '23:00');
    h.clock.set(wib('2026-12-11', '07:30'));
    expect(await tick()).toBe('empty');

    await h.pin('Muncul siang');
    h.clock.set(wib('2026-12-11', '12:00'));
    expect(await tick()).toBe('exists');
    expect(h.webpush.sent).toEqual([]);
    expect(await h.asMigrator('select 1 from public.delivery_log')).toEqual([]);

    h.clock.set(wib('2026-12-12', '07:30'));
    expect(await tick()).toBe('queued');
  });

  it('does not call a day empty while a strategy is failing', async () => {
    const broken = defineModule({
      id: 'broken',
      briefingSections: [{ id: 'broken.due', label: 'Rusak', icon: 'cube', order: 70 }],
      resurfacingStrategies: [
        defineResurfacingStrategy({
          id: 'broken.due',
          sections: ['broken.due'],
          collect: async () => {
            throw new Error('down');
          },
        }),
      ],
    });
    h.clock.set(wib('2026-12-11', '07:30'));
    await expect(digest([broken])).rejects.toThrow('briefing is incomplete');
    expect(await h.asMigrator('select 1 from public.notification_intents')).toEqual([]);
    expect(await tick()).toBe('empty');
  });

  it('a digest due during quiet hours waits until they end', async () => {
    await h.configure({ digestTime: '06:00' });
    await h.pin('Catatan');
    h.clock.set(wib('2026-12-11', '06:00'));
    expect(await tick()).toBe('queued');
    h.clock.set(wib('2026-12-11', '06:59'));
    await h.dispatch();
    expect(h.webpush.sent).toEqual([]);
    h.clock.set(wib('2026-12-11', '07:00'));
    await h.dispatch();
    expect(h.webpush.sent).toHaveLength(2);
  });

  it('changing the timezone after the digest went out sends no second digest that day', async () => {
    await h.pin('Catatan');
    h.clock.set(wib('2026-12-11', '07:30'));
    expect(await tick()).toBe('queued');
    await h.asMigrator(`update public.user_settings set timezone = 'America/New_York'`);

    const seen = new Set<DigestRun>();
    // Half-hour ticks until 07:30 in New York on 11 December, twelve hours later.
    for (let minute = 0; minute <= 12 * 60; minute += 30) {
      h.clock.set(new Date(wib('2026-12-11', '07:30').getTime() + minute * 60_000));
      seen.add(await tick());
    }
    expect([...seen].sort()).toEqual(['exists', 'not_yet', 'recent']);
    expect(h.webpush.sent).toHaveLength(2);
  });

  it('digest payloads carry counts and opaque links only', async () => {
    await h.pin(SENTINEL);
    h.clock.set(wib('2026-12-11', '07:30'));
    await tick();
    expect(h.webpush.sent).toHaveLength(2);
    for (const { message } of h.webpush.sent) {
      expect(`${message.title} ${message.body}`).not.toContain(SENTINEL);
      expect(message.url).toBe('/');
    }
  });

  it('runs as the worker task every minute', async () => {
    await h.pin('Catatan');
    h.clock.set(wib('2026-12-11', '07:30'));
    const task = createDigestTask({ ...h.deps, briefing: serviceWith() });
    expect(task).toMatchObject({ id: 'platform.digest', intervalMs: 60_000 });
    await task.run(h.scope(), new AbortController().signal);
    expect(await h.asMigrator('select item_key from public.notification_intents')).toEqual([{ item_key: 'digest:2026-12-11' }]);
  });
});

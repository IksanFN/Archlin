import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { ResurfacingStrategy, SurfaceItem } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSpaceService, createTreeService } from '../../entities';
import { createEventPublisher } from '../../events';
import { PLATFORM_EVENTS } from '../../platform-events';
import { ownerContext } from '../owner-context';
import { createReviewScheduleService } from '../schedule-service';
import { createDailyPinStrategy } from './daily-pin';
import { createOnceReminderStrategy } from './once-reminder';
import { createSpacedReviewStrategy } from './spaced-review';

// 08:00 on Friday 11 December 2026 in Jakarta.
const NOW = new Date('2026-12-11T01:00:00.000Z');
const DAY_MS = 86_400_000;
const clock = new FakeClock(NOW);
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const schedules = createReviewScheduleService({ clock, ids: systemIds });
const once = createOnceReminderStrategy();
const daily = createDailyPinStrategy();
const spaced = createSpacedReviewStrategy();

let urls: TestDbUrls;
let ownerA: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let spaceId: string;

const scopeA = () => issueOwnerScope(ownerA);

const asMigrator = async <T>(work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

const entity = async (title = 'Catatan'): Promise<string> =>
  (
    await uow.write(scopeA(), (tx) =>
      tree.create(tx, { kind: 'fixture.item', spaceId, parentId: null, title, icon: null, placement: 'last' }),
    )
  ).id;

interface Seed {
  origin?: string;
  mode: 'once' | 'daily' | 'spaced';
  dueOn: string;
  step?: number;
  remindAt?: string | null;
  status?: 'active' | 'done';
  notify?: boolean;
  lastReviewedAt?: string | null;
}

const seed = async (entityId: string, row: Seed): Promise<string> => {
  const id = crypto.randomUUID();
  await asMigrator((client) =>
    client.query(
      `INSERT INTO public.review_schedules
         (id, owner_id, entity_id, origin, mode, step, due_on, remind_at_time, last_reviewed_at, notify, status,
          created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), now())`,
      [
        id,
        ownerA,
        entityId,
        row.origin ?? 'manual',
        row.mode,
        row.step ?? 0,
        row.dueOn,
        row.remindAt ?? null,
        row.lastReviewedAt ?? null,
        row.notify ?? true,
        row.status ?? 'active',
      ],
    ),
  );
  return id;
};

const row = (id: string) =>
  asMigrator(async (client) => {
    const { rows } = await client.query<{
      step: number;
      due_on: string;
      status: string;
      acknowledged_on: string | null;
      last_reviewed_at: Date | null;
    }>(
      `SELECT step, due_on::text, status, acknowledged_on::text, last_reviewed_at
       FROM public.review_schedules WHERE id = $1`,
      [id],
    );
    return rows[0];
  });

const collect = (strategy: ResurfacingStrategy) =>
  uow.read(scopeA(), async (tx) => strategy.collect(await ownerContext(tx, clock), tx));

const first = async (strategy: ResurfacingStrategy): Promise<SurfaceItem> => {
  const [item] = await collect(strategy);
  if (!item) throw new Error(`${strategy.id} collected nothing`);
  return item;
};

const act = (strategy: ResurfacingStrategy, item: SurfaceItem, actionId: string) =>
  uow.write(scopeA(), async (tx) => strategy.act?.(item, actionId, await ownerContext(tx, clock), tx));

beforeAll(async () => {
  ({ urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'schedule-strategies-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  clock.set(NOW);
  await asMigrator(async (client) => {
    await client.query('DELETE FROM public.entities');
    await client.query('DELETE FROM public.spaces');
  });
  spaceId = (await uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Basis', icon: null }))).id;
});

describe('once reminder strategy', () => {
  it('shows a reminder due today with its time and an overdue one as late, not future or done ones', async () => {
    const today = await entity('Hari ini');
    const late = await entity('Lewat');
    const todayId = await seed(today, { mode: 'once', dueOn: '2026-12-11', remindAt: '14:00' });
    const lateId = await seed(late, { origin: 'field:valid_until', mode: 'once', dueOn: '2026-12-09' });
    await seed(await entity(), { mode: 'once', dueOn: '2026-12-12' });
    await seed(await entity(), { mode: 'once', dueOn: '2026-12-11', status: 'done' });

    const items = await collect(once);
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.entity?.id === today)).toMatchObject({
      key: `once:${todayId}:2026-12-11`,
      strategyId: 'platform.onceReminder',
      section: 'platform.reminders',
      reason: 'Pengingat pukul 14.00',
      priority: 0,
      entity: { id: today, kind: 'fixture.item' },
    });
    expect(items.find((item) => item.entity?.id === late)).toMatchObject({
      key: `once:${lateId}:2026-12-09`,
      reason: 'Terlambat 2 hari',
      priority: 2,
    });
    expect(items[0]?.actions.map((action) => action.id)).toEqual(['done', 'snoozeDay', 'snoozeWeek']);
  });

  it('leaves a timed or silenced reminder out of the digest', async () => {
    const timed = await entity();
    const plain = await entity();
    const silent = await entity();
    await seed(timed, { mode: 'once', dueOn: '2026-12-11', remindAt: '14:00' });
    await seed(plain, { mode: 'once', dueOn: '2026-12-11' });
    await seed(silent, { mode: 'once', dueOn: '2026-12-11', notify: false });

    const notify = new Map((await collect(once)).map((item) => [item.entity?.id, item.notify]));
    expect(notify).toEqual(new Map([[timed, 'none'], [plain, 'digest'], [silent, 'none']]));
  });

  it('Tandai selesai closes it, and a repeat changes nothing more', async () => {
    const id = await seed(await entity(), { mode: 'once', dueOn: '2026-12-11' });
    const item = await first(once);
    await act(once, item, 'done');
    await act(once, item, 'snoozeDay');
    expect(await row(id)).toMatchObject({ status: 'done', due_on: '2026-12-11' });
    expect(await collect(once)).toEqual([]);
  });

  it('Tunda moves the due date from today, once', async () => {
    const day = await seed(await entity(), { mode: 'once', dueOn: '2026-12-09' });
    const item = await first(once);
    await act(once, item, 'snoozeDay');
    await act(once, item, 'snoozeDay');
    expect(await row(day)).toMatchObject({ status: 'active', due_on: '2026-12-12' });

    const week = await seed(await entity(), { mode: 'once', dueOn: '2026-12-11' });
    await act(once, await first(once), 'snoozeWeek');
    expect(await row(week)).toMatchObject({ due_on: '2026-12-18' });
  });
});

describe('daily pin strategy', () => {
  it('shows until read today and comes back tomorrow', async () => {
    const id = await seed(await entity(), { mode: 'daily', dueOn: '2026-12-01' });
    const item = await first(daily);
    expect(item).toMatchObject({
      key: `daily:${id}:2026-12-11`,
      section: 'platform.pinned',
      reason: 'Wajib dibaca setiap hari',
      priority: 0,
      notify: 'digest',
      actions: [{ id: 'read', label: 'Sudah dibaca' }],
    });

    await act(daily, item, 'read');
    expect(await collect(daily)).toEqual([]);
    expect(await row(id)).toMatchObject({ acknowledged_on: '2026-12-11' });

    clock.set(new Date(NOW.getTime() + DAY_MS));
    expect((await first(daily)).key).toBe(`daily:${id}:2026-12-12`);
  });

  it('leaves a schedule the owner re-armed after the list was loaded', async () => {
    const page = await entity();
    await seed(page, { mode: 'daily', dueOn: '2026-12-11' });
    const stale = await first(daily);
    await uow.write(scopeA(), (tx) => schedules.setReminder(tx, { entityId: page, choice: 'spaced' }));

    await act(daily, stale, 'read');

    const after = await uow.read(scopeA(), (tx) => schedules.forEntity(tx, page));
    expect(after).toMatchObject([{ mode: 'spaced', acknowledgedOn: null, dueOn: '2026-12-12' }]);
  });
});

describe('spaced review strategy', () => {
  const grade = async (actionId: string) => {
    const id = await seed(await entity(), { mode: 'spaced', step: 2, dueOn: '2026-12-11' });
    const item = await first(spaced);
    await act(spaced, item, actionId);
    await act(spaced, item, actionId);
    const after = await row(id);
    await asMigrator((client) => client.query('DELETE FROM public.review_schedules'));
    return after;
  };

  it('Ingat climbs, Samar keeps the step, Lupa resets, each counted from today and only once', async () => {
    expect(await grade('remember')).toMatchObject({ step: 3, due_on: '2026-12-25', last_reviewed_at: NOW });
    expect(await grade('fuzzy')).toMatchObject({ step: 2, due_on: '2026-12-18', last_reviewed_at: NOW });
    expect(await grade('forgot')).toMatchObject({ step: 0, due_on: '2026-12-12', last_reviewed_at: NOW });
  });

  it('names the review and how long ago the last one was, ranked by days overdue', async () => {
    const id = await seed(await entity(), {
      mode: 'spaced',
      step: 2,
      dueOn: '2026-12-10',
      lastReviewedAt: '2026-12-04T02:00:00Z',
    });
    expect(await first(spaced)).toMatchObject({
      key: `spaced:${id}:2026-12-11`,
      section: 'platform.review',
      reason: 'Review ke-3 · terakhir 7 hari lalu',
      priority: 1,
      notify: 'digest',
      actions: [
        { id: 'remember', label: 'Ingat' },
        { id: 'fuzzy', label: 'Samar' },
        { id: 'forgot', label: 'Lupa' },
      ],
    });
  });
});

describe('schedule strategies together', () => {
  it('leave out items of a page in the Trash and rediscover mute rows', async () => {
    const trashed = await entity();
    await seed(trashed, { mode: 'once', dueOn: '2026-12-11' });
    const pinned = await entity();
    await seed(pinned, { mode: 'daily', dueOn: '2026-12-11' });
    const reviewed = await entity();
    await seed(reviewed, { mode: 'spaced', dueOn: '2026-12-11' });
    await seed(await entity(), {
      origin: 'rediscover_mute',
      mode: 'once',
      dueOn: '2026-12-01',
      status: 'done',
      notify: false,
    });
    for (const id of [trashed, pinned, reviewed]) await uow.write(scopeA(), (tx) => tree.trash(tx, id));

    expect(await collect(once)).toEqual([]);
    expect(await collect(daily)).toEqual([]);
    expect(await collect(spaced)).toEqual([]);
  });

  it('keep the same keys within one day', async () => {
    await seed(await entity(), { mode: 'once', dueOn: '2026-12-11' });
    const before = (await collect(once)).map((item) => item.key);
    clock.set(new Date(NOW.getTime() + 10 * 3_600_000));
    expect((await collect(once)).map((item) => item.key)).toEqual(before);
  });

  it('refuse an unknown action without writing', async () => {
    const ids = [
      await seed(await entity(), { mode: 'once', dueOn: '2026-12-11' }),
      await seed(await entity(), { mode: 'daily', dueOn: '2026-12-11' }),
      await seed(await entity(), { mode: 'spaced', dueOn: '2026-12-11' }),
    ];
    const before = await Promise.all(ids.map(row));
    for (const strategy of [once, daily, spaced]) {
      await expect(act(strategy, await first(strategy), 'nope')).rejects.toMatchObject({ code: 'unknown_action' });
    }
    expect(await Promise.all(ids.map(row))).toEqual(before);
  });
});

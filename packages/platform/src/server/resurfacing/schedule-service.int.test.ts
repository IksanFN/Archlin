import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildRegistry, systemIds } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { REMINDER_MAX_DAYS_AHEAD, addDays } from '../../contracts';
import type { SetReminderInput } from '../../contracts';
import { createSpaceService, createTreeService } from '../entities';
import { createEventPublisher } from '../events';
import { PLATFORM_EVENTS } from '../platform-events';
import { createReviewScheduleService } from './schedule-service';

// 00:30 on Friday 11 December 2026 in Jakarta, still 10 December in New York.
const NOW = new Date('2026-12-10T17:30:00.000Z');
const clock = new FakeClock(NOW);
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const schedules = createReviewScheduleService({ clock, ids: systemIds });

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let spaceId: string;
let entityId: string;

const scopeA = () => issueOwnerScope(ownerA);
const scopeB = () => issueOwnerScope(ownerB);

const asMigrator = async <T>(work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

const makeEntity = async (title: string): Promise<string> =>
  (
    await uow.write(scopeA(), (tx) =>
      tree.create(tx, { kind: 'fixture.item', spaceId, parentId: null, title, icon: null, placement: 'last' }),
    )
  ).id;

type Choice =
  | { choice: 'daily' | 'spaced' | 'none' }
  | { choice: 'once'; date: string; time: string | null };

const set = (choice: Choice) =>
  uow.write(scopeA(), (tx) => schedules.setReminder(tx, { entityId, ...choice } as SetReminderInput));

const read = () => uow.read(scopeA(), (tx) => schedules.forEntity(tx, entityId));

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'schedule-service-test', max: 4 });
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
    await client.query(`UPDATE public.user_settings SET timezone = 'Asia/Jakarta'`);
  });
  spaceId = (await uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Basis', icon: null }))).id;
  entityId = await makeEntity('Catatan');
});

describe('ReviewScheduleService', () => {
  it('Setiap hari starts today, Review berkala tomorrow at step 0, Sekali pada on the chosen date and time', async () => {
    expect(await set({ choice: 'daily' })).toMatchObject([{ origin: 'manual', mode: 'daily', dueOn: '2026-12-11' }]);
    expect(await set({ choice: 'spaced' })).toMatchObject([{ mode: 'spaced', step: 0, dueOn: '2026-12-12' }]);
    expect(await set({ choice: 'once', date: '2026-12-24', time: '09:00' })).toMatchObject([
      { mode: 'once', dueOn: '2026-12-24', remindAt: '09:00', status: 'active' },
    ]);
  });

  it('choosing again replaces the manual schedule and resets its progress', async () => {
    await set({ choice: 'spaced' });
    await asMigrator((client) =>
      client.query(`UPDATE public.review_schedules SET step = 3, last_reviewed_at = now()`),
    );
    expect(await set({ choice: 'daily' })).toEqual([
      expect.objectContaining({ mode: 'daily', step: 0, lastReviewedAt: null, acknowledgedOn: null }),
    ]);
  });

  it('choosing the same schedule again after it was handled gives it a new identity', async () => {
    const [first] = await set({ choice: 'once', date: '2026-12-11', time: '14:00' });
    await asMigrator((client) => client.query(`UPDATE public.review_schedules SET status = 'done'`));
    const [again] = await set({ choice: 'once', date: '2026-12-11', time: '14:00' });
    expect(again).toMatchObject({ status: 'active', dueOn: '2026-12-11' });
    // Item keys carry the id, so a repeated action or send is not mistaken for the handled one.
    expect(again?.id).not.toBe(first?.id);
  });

  it('saving an unchanged schedule keeps its identity', async () => {
    const [first] = await set({ choice: 'once', date: '2026-12-11', time: '14:00' });
    const [again] = await set({ choice: 'once', date: '2026-12-11', time: '14:00' });
    expect(again?.id).toBe(first?.id);
  });

  it('Tidak removes only the manual schedule', async () => {
    await set({ choice: 'daily' });
    await uow.write(scopeA(), (tx) =>
      schedules.applyFieldReminders(tx, entityId, {
        set: [{ key: 'valid_until', dueOn: '2026-12-24' }],
        ensure: [],
        remove: [],
        keepOnly: null,
      }),
    );
    expect((await set({ choice: 'none' })).map((s) => s.origin)).toEqual(['field:valid_until']);
  });

  it('refuses yesterday and a date more than ten years ahead', async () => {
    await expect(set({ choice: 'once', date: '2026-12-10', time: null })).rejects.toMatchObject({
      code: 'reminder_date_past',
    });
    const latest = addDays('2026-12-11', REMINDER_MAX_DAYS_AHEAD);
    await expect(set({ choice: 'once', date: addDays(latest, 1), time: null })).rejects.toMatchObject({
      code: 'reminder_date_too_far',
    });
    expect(await set({ choice: 'once', date: latest, time: null })).toMatchObject([{ dueOn: latest }]);
    expect(await set({ choice: 'once', date: '2026-12-11', time: null })).toMatchObject([{ dueOn: '2026-12-11' }]);
  });

  it('refuses an entity in the Trash and an unknown entity', async () => {
    await uow.write(scopeA(), (tx) => tree.trash(tx, entityId));
    await expect(set({ choice: 'daily' })).rejects.toMatchObject({ code: 'entity_in_trash' });
    entityId = crypto.randomUUID();
    await expect(set({ choice: 'daily' })).rejects.toMatchObject({ code: 'entity_not_found' });
  });

  it('type default adds a manual schedule only when none exists', async () => {
    const apply = (mode: 'none' | 'daily' | 'spaced') =>
      uow.write(scopeA(), (tx) => schedules.applyTypeDefault(tx, entityId, mode));
    await apply('none');
    expect(await read()).toEqual([]);
    await apply('spaced');
    expect(await read()).toMatchObject([{ origin: 'manual', mode: 'spaced', step: 0, dueOn: '2026-12-12' }]);
    await set({ choice: 'once', date: '2026-12-24', time: null });
    await apply('daily');
    expect(await read()).toMatchObject([{ mode: 'once', dueOn: '2026-12-24' }]);
  });

  it('field reminders: set reactivates, ensure never touches, remove and keepOnly delete', async () => {
    const apply = (plan: {
      set?: { key: string; dueOn: string }[];
      ensure?: { key: string; dueOn: string }[];
      remove?: string[];
      keepOnly?: string[] | null;
    }) =>
      uow.write(scopeA(), (tx) =>
        schedules.applyFieldReminders(tx, entityId, { set: [], ensure: [], remove: [], keepOnly: null, ...plan }),
      );

    await apply({ set: [{ key: 'valid_until', dueOn: '2026-12-24' }] });
    await asMigrator((client) => client.query(`UPDATE public.review_schedules SET status = 'done'`));
    await apply({ ensure: [{ key: 'valid_until', dueOn: '2027-01-01' }] });
    expect(await read()).toMatchObject([{ origin: 'field:valid_until', status: 'done', dueOn: '2026-12-24' }]);
    await apply({ set: [{ key: 'valid_until', dueOn: '2027-01-01' }] });
    expect(await read()).toMatchObject([{ mode: 'once', status: 'active', dueOn: '2027-01-01', remindAt: null }]);

    await apply({ ensure: [{ key: 'renewal', dueOn: '2027-02-01' }] });
    expect((await read()).map((s) => s.origin)).toEqual(['field:renewal', 'field:valid_until']);
    await apply({ remove: ['renewal'] });
    expect((await read()).map((s) => s.origin)).toEqual(['field:valid_until']);
    await apply({ keepOnly: ['valid_until'] });
    expect(await read()).toHaveLength(1);
    await apply({ keepOnly: [] });
    expect(await read()).toEqual([]);
  });

  it('lists the manual schedule first and never a rediscover mute', async () => {
    await uow.write(scopeA(), (tx) =>
      schedules.applyFieldReminders(tx, entityId, {
        set: [{ key: 'b_date', dueOn: '2026-12-24' }, { key: 'a_date', dueOn: '2026-12-24' }],
        ensure: [],
        remove: [],
        keepOnly: null,
      }),
    );
    await set({ choice: 'daily' });
    await asMigrator((client) =>
      client.query(
        `INSERT INTO public.review_schedules
           (id, owner_id, entity_id, origin, mode, due_on, notify, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'rediscover_mute', 'once', '2027-03-11', false, 'done', now(), now())`,
        [crypto.randomUUID(), ownerA, entityId],
      ),
    );
    expect((await read()).map((s) => s.origin)).toEqual(['manual', 'field:a_date', 'field:b_date']);
  });

  it('today follows the owner timezone', async () => {
    await asMigrator((client) => client.query(`UPDATE public.user_settings SET timezone = 'America/New_York'`));
    expect(await set({ choice: 'daily' })).toMatchObject([{ dueOn: '2026-12-10' }]);
  });

  it('owner B can neither read nor change owner A schedules', async () => {
    await set({ choice: 'daily' });
    expect(await uow.read(scopeB(), (tx) => schedules.forEntity(tx, entityId))).toEqual([]);
    await expect(
      uow.write(scopeB(), (tx) => schedules.setReminder(tx, { entityId, choice: 'none' })),
    ).rejects.toMatchObject({ code: 'entity_not_found' });
    expect(await read()).toHaveLength(1);
  });
});

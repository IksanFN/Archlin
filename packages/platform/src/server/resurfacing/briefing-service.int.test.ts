import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, defineModule, defineResurfacingStrategy, systemIds } from '@archlin/kernel';
import type { ModuleDraft } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock, noopLogger } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { createMemoryDestination } from '@archlin/testing/logging';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BriefingActInput } from '../../contracts';
import { createSpaceService, createTreeService } from '../entities';
import { createEventPublisher } from '../events';
import { createLogger } from '../logging';
import { PLATFORM_EVENTS } from '../platform-events';
import { createBriefingService } from './briefing-service';
import { createReviewScheduleService } from './schedule-service';

// 08:00 on Friday 11 December 2026 in Jakarta.
const NOW = new Date('2026-12-11T01:00:00.000Z');
const SENTINEL = 'SENTINEL-briefing-title';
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
// The entity the "late" module reports; its strategy deliberately does not check the Trash.
let lateEntity: string | null = null;

const scopeA = () => issueOwnerScope(ownerA);

const lateModule = defineModule({
  id: 'late',
  briefingSections: [{ id: 'late.due', label: 'Belakangan', icon: 'cube', order: 60 }],
  resurfacingStrategies: [
    defineResurfacingStrategy({
      id: 'late.due',
      sections: ['late.due'],
      collect: async (ctx) =>
        lateEntity === null
          ? []
          : [
              {
                key: `lateDue:${lateEntity}:${ctx.today}`,
                strategyId: 'late.due',
                entity: { id: lateEntity, kind: 'fixture.item' },
                section: 'late.due',
                reason: 'Belakangan',
                priority: 0,
                actions: [{ id: 'done', label: 'Selesai' }],
                notify: 'digest',
              },
            ],
      act: async () => {},
    }),
  ],
});

const failing = (id: string, collect: Parameters<typeof defineResurfacingStrategy>[0]['collect']): ModuleDraft =>
  defineModule({
    id,
    briefingSections: [{ id: `${id}.due`, label: id, icon: 'cube', order: 70 }],
    resurfacingStrategies: [defineResurfacingStrategy({ id: `${id}.due`, sections: [`${id}.due`], collect })],
  });

const serviceWith = (modules: ModuleDraft[] = [], extra: { timeoutMs?: number; logger?: typeof noopLogger } = {}) =>
  createBriefingService({
    uow,
    registry: buildRegistry([fixtureModule, ...modules], PLATFORM_EVENTS),
    clock,
    ids: systemIds,
    logger: noopLogger,
    ...extra,
  });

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

const seed = async (
  entityId: string,
  row: { mode: 'once' | 'daily' | 'spaced'; dueOn?: string; origin?: string },
): Promise<string> => {
  const id = crypto.randomUUID();
  await asMigrator((client) =>
    client.query(
      `INSERT INTO public.review_schedules (id, owner_id, entity_id, origin, mode, due_on, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now(), now())`,
      [id, ownerA, entityId, row.origin ?? 'manual', row.mode, row.dueOn ?? '2026-12-11'],
    ),
  );
  return id;
};

const fixtureDue = (entityId: string) =>
  asMigrator((client) =>
    client.query(`INSERT INTO public.fixture_item_due (owner_id, entity_id, due_on) VALUES ($1, $2, '2026-12-11')`, [
      ownerA,
      entityId,
    ]),
  );

const viewed = (entityId: string, daysAgo: number, starred = false) =>
  asMigrator((client) =>
    client.query(
      `UPDATE public.entities SET last_viewed_at = $2, created_at = $3, is_starred = $4 WHERE id = $1`,
      [entityId, new Date(NOW.getTime() - daysAgo * 86_400_000), new Date('2026-01-01T00:00:00Z'), starred],
    ),
  );

const inboxItem = () =>
  asMigrator((client) =>
    client.query(
      `INSERT INTO public.inbox_items
         (id, owner_id, source_adapter, raw_text, parsed, status, client_capture_id, request_hash, created_at)
       VALUES ($1, $2, 'quick', 'teks', '{"format":"plain"}', 'new', $3, repeat('a', 64), $4)`,
      [crypto.randomUUID(), ownerA, crypto.randomUUID(), NOW],
    ),
  );

const actionsRecorded = () =>
  asMigrator(async (client) => (await client.query('SELECT item_key FROM public.briefing_actions')).rowCount);

const scheduleRow = (id: string) =>
  asMigrator(async (client) => {
    const { rows } = await client.query<{ step: number; status: string }>(
      'SELECT step, status FROM public.review_schedules WHERE id = $1',
      [id],
    );
    return rows[0];
  });

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'briefing-test', max: 10 });
  uow = createOwnerUnitOfWork(db);
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  clock.set(NOW);
  lateEntity = null;
  await asMigrator(async (client) => {
    await client.query('DELETE FROM public.briefing_actions');
    await client.query('DELETE FROM public.inbox_items');
    await client.query('DELETE FROM public.entities');
    await client.query('DELETE FROM public.spaces');
  });
  spaceId = (await uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Basis', icon: null }))).id;
});

describe('BriefingService.get', () => {
  it('orders entries by section order, then priority, then title', async () => {
    await seed(await entity('Zeta'), { mode: 'daily' });
    await seed(await entity('Cemara'), { mode: 'once' });
    await seed(await entity('apel'), { mode: 'once' });
    await seed(await entity('Lama'), { mode: 'once', dueOn: '2026-12-09' });

    const briefing = await serviceWith().get(scopeA());

    expect(briefing.entries.map((entry) => entry.entity?.title)).toEqual(['Lama', 'apel', 'Cemara', 'Zeta']);
    expect(briefing).toMatchObject({ today: '2026-12-11', timezone: 'Asia/Jakarta' });
  });

  it('describes each entry with its page, its actions and the section counts', async () => {
    const page = await entity('Rotasi kunci');
    const id = await seed(page, { mode: 'spaced' });
    await asMigrator((client) =>
      client.query(
        `INSERT INTO public.search_documents
           (owner_id, entity_id, kind, title, aliases_text, context_text, body_text, body_truncated, summary, facets,
            text_hash, doc_hash, indexed_at, embed_requested_at)
         VALUES ($1, $2, 'fixture.item', 'Rotasi kunci', '', '', '', false, 'Ganti kunci tiap kuartal', '{}',
                 repeat('a', 64), repeat('a', 64), now(), now())`,
        [ownerA, page],
      ),
    );
    await inboxItem();

    const briefing = await serviceWith().get(scopeA());

    expect(briefing.entries).toEqual([
      {
        key: `spaced:${id}:2026-12-11`,
        strategyId: 'platform.spacedReview',
        section: 'platform.review',
        reason: 'Review pertama',
        alsoReasons: [],
        priority: 0,
        actions: [
          { id: 'remember', label: 'Ingat' },
          { id: 'fuzzy', label: 'Samar' },
          { id: 'forgot', label: 'Lupa' },
        ],
        count: 1,
        entity: {
          id: page,
          kind: 'fixture.item',
          title: 'Rotasi kunci',
          icon: null,
          spaceSlug: 'basis',
          spaceName: 'Basis',
          summary: 'Ganti kunci tiap kuartal',
        },
      },
      expect.objectContaining({ section: 'platform.inbox', count: 1, entity: null }),
    ]);
    expect(briefing.sections.map((section) => [section.id, section.summaryLabel, section.count, section.failed])).toEqual([
      ['platform.reminders', 'pengingat', 0, false],
      ['fixture.due', 'jatuh tempo fixture', 0, false],
      ['platform.pinned', 'wajib dibaca', 0, false],
      ['platform.review', 'review', 1, false],
      ['platform.inbox', 'inbox', 1, false],
      ['platform.rediscover', 'mungkin kamu lupa', 0, false],
    ]);
    expect(briefing).toMatchObject({ digestTime: '07:30', skipWeekends: false, doneToday: 0 });
  });

  it('merges two schedules of one page into one entry in the earliest section and keeps the other reason', async () => {
    const page = await entity();
    await seed(page, { mode: 'spaced' });
    await seed(page, { mode: 'once', origin: 'field:valid_until' });

    const { entries } = await serviceWith().get(scopeA());

    expect(entries).toMatchObject([
      { section: 'platform.reminders', reason: 'Pengingat hari ini', alsoReasons: ['Review pertama'] },
    ]);
  });

  it('after the first schedule of a merged page is done, the second appears on its own', async () => {
    const page = await entity();
    await seed(page, { mode: 'spaced' });
    await seed(page, { mode: 'once', origin: 'field:valid_until' });
    const service = serviceWith();
    const [merged] = (await service.get(scopeA())).entries;
    if (!merged) throw new Error('nothing merged');

    await service.act(scopeA(), { strategyId: merged.strategyId, itemKey: merged.key, actionId: 'done' });

    const after = await service.get(scopeA());
    expect(after.entries).toMatchObject([{ section: 'platform.review', reason: 'Review pertama', alsoReasons: [] }]);
    expect(after.doneToday).toBe(1);
  });

  it('never lets Mungkin kamu lupa absorb a page another section already shows', async () => {
    const page = await entity();
    await viewed(page, 90, true);
    lateEntity = page;

    const { entries } = await serviceWith([lateModule]).get(scopeA());

    expect(entries).toMatchObject([{ section: 'late.due', alsoReasons: [] }]);
  });

  it('drops an item whose page is in the Trash, even when its strategy still reports it', async () => {
    lateEntity = await entity();
    const service = serviceWith([lateModule]);
    const [entry] = (await service.get(scopeA())).entries;
    if (!entry) throw new Error('nothing reported');
    await uow.write(scopeA(), (tx) => tree.trash(tx, lateEntity ?? ''));

    expect((await service.get(scopeA())).entries).toEqual([]);
    expect(
      await service.act(scopeA(), { strategyId: entry.strategyId, itemKey: entry.key, actionId: 'done' }),
    ).toEqual({ status: 'gone' });
    expect(await actionsRecorded()).toBe(0);
  });

  it('a failing strategy marks its sections failed and the rest still load', async () => {
    await seed(await entity(), { mode: 'daily' });
    const broken = failing('broken', async () => {
      throw new Error('boom');
    });

    const briefing = await serviceWith([broken]).get(scopeA());

    expect(briefing.sections.filter((section) => section.failed).map((section) => section.id)).toEqual(['broken.due']);
    expect(briefing.entries).toMatchObject([{ section: 'platform.pinned' }]);
  });

  it('cuts off a strategy slower than the timeout', async () => {
    const slow = failing('slow', async (_ctx, tx) => {
      await sql`select pg_sleep(5)`.execute(sqlFor(tx));
      return [];
    });
    const started = performance.now();

    const briefing = await serviceWith([slow], { timeoutMs: 500 }).get(scopeA());

    expect(performance.now() - started).toBeLessThan(3_000);
    expect(briefing.sections.find((section) => section.id === 'slow.due')?.failed).toBe(true);
  });

  it('drops an item that names a section its strategy did not declare', async () => {
    const stray = failing('stray', async (ctx) => [
      {
        key: `stray:one:${ctx.today}`,
        strategyId: 'stray.due',
        section: 'platform.review',
        reason: 'Menyusup',
        priority: 0,
        actions: [],
        notify: 'digest',
      },
    ]);

    expect((await serviceWith([stray]).get(scopeA())).entries).toEqual([]);
  });

  it('doneToday leaves out dismissed Mungkin kamu lupa suggestions', async () => {
    await asMigrator((client) =>
      client.query(
        `INSERT INTO public.briefing_actions (owner_id, day, item_key, strategy_id, action_id, acted_at)
         VALUES ($1, '2026-12-11', 'daily:a:2026-12-11', 'platform.dailyPin', 'read', now()),
                ($1, '2026-12-11', 'rediscover:b:2026-12-11', 'platform.rediscover', 'mute', now())`,
        [ownerA],
      ),
    );
    expect((await serviceWith().get(scopeA())).doneToday).toBe(1);
  });

  it('doneToday counts the actions of the owner today only', async () => {
    await asMigrator((client) =>
      client.query(
        `INSERT INTO public.briefing_actions (owner_id, day, item_key, strategy_id, action_id, acted_at)
         VALUES ($1, '2026-12-11', 'daily:a:2026-12-11', 'platform.dailyPin', 'read', now()),
                ($1, '2026-12-10', 'daily:a:2026-12-10', 'platform.dailyPin', 'read', now()),
                ($2, '2026-12-11', 'daily:b:2026-12-11', 'platform.dailyPin', 'read', now())`,
        [ownerA, ownerB],
      ),
    );
    expect((await serviceWith().get(scopeA())).doneToday).toBe(1);
  });

  it('lists the three last viewed pages once nothing but Mungkin kamu lupa remains', async () => {
    for (const [title, daysAgo] of [['empat', 4], ['satu', 1], ['tiga', 3], ['dua', 2]] as const) {
      await viewed(await entity(title), daysAgo);
    }
    await viewed(await entity('Terlupa'), 90, true);
    const pinned = await entity('Wajib');
    await seed(pinned, { mode: 'daily' });
    const service = serviceWith();

    expect((await service.get(scopeA())).recent).toEqual([]);

    await asMigrator((client) => client.query('DELETE FROM public.review_schedules'));
    const briefing = await service.get(scopeA());
    expect(briefing.entries).toMatchObject([{ section: 'platform.rediscover' }]);
    expect(briefing.recent.map((page) => page.title)).toEqual(['satu', 'dua', 'tiga']);
    expect(briefing.recent[0]).toMatchObject({ spaceSlug: 'basis', kind: 'fixture.item' });
  });

  it('reports the next due date after today, ignoring pages in the Trash', async () => {
    await seed(await entity(), { mode: 'once', dueOn: '2026-12-20' });
    const trashed = await entity();
    await seed(trashed, { mode: 'once', dueOn: '2026-12-13' });
    await uow.write(scopeA(), (tx) => tree.trash(tx, trashed));

    expect((await serviceWith().get(scopeA())).nextDueOn).toBe('2026-12-20');
    await asMigrator((client) => client.query('DELETE FROM public.review_schedules'));
    expect((await serviceWith().get(scopeA())).nextDueOn).toBeNull();
  });

  it('S5: the fixture module adds its section between Pengingat and Wajib dibaca without platform changes', async () => {
    await seed(await entity(), { mode: 'daily' });
    await seed(await entity(), { mode: 'once' });
    await fixtureDue(await entity('Dari modul'));

    const { entries } = await serviceWith().get(scopeA());

    expect(entries.map((entry) => entry.section)).toEqual(['platform.reminders', 'fixture.due', 'platform.pinned']);
    const fixture = entries[1];
    expect(fixture).toMatchObject({ strategyId: 'fixture.due', entity: { title: 'Dari modul' } });
  });
});

describe('BriefingService.act', () => {
  const spacedItem = async () => {
    const id = await seed(await entity(), { mode: 'spaced' });
    const input: BriefingActInput = {
      strategyId: 'platform.spacedReview',
      itemKey: `spaced:${id}:2026-12-11`,
      actionId: 'remember',
    };
    return { id, input };
  };

  it('moves the ladder one step for two parallel Ingat on one item', async () => {
    const service = serviceWith();
    // Several rounds, so the two calls overlap in more than one order.
    for (let round = 0; round < 5; round += 1) {
      const { id, input } = await spacedItem();
      const results = await Promise.all([service.act(scopeA(), input), service.act(scopeA(), input)]);
      expect(results.map((result) => result.status).sort()).toEqual(['already_done', 'done']);
      expect((await scheduleRow(id))?.step).toBe(1);
    }
  });

  it('answers already_done for a finished item and gone for a vanished one', async () => {
    const service = serviceWith();
    const { input } = await spacedItem();
    expect(await service.act(scopeA(), input)).toEqual({ status: 'done' });
    expect(await service.act(scopeA(), input)).toEqual({ status: 'already_done' });
    expect(await service.act(scopeA(), { ...input, itemKey: `spaced:${crypto.randomUUID()}:2026-12-11` })).toEqual({
      status: 'gone',
    });
  });

  it('completes a reminder that was set again after being finished the same day', async () => {
    const service = serviceWith();
    const page = await entity();
    const remind = () =>
      uow.write(scopeA(), (tx) =>
        schedules.setReminder(tx, { entityId: page, choice: 'once', date: '2026-12-11', time: null }),
      );
    const finish = async () => {
      const [entry] = (await service.get(scopeA())).entries;
      if (!entry) throw new Error('nothing due');
      return service.act(scopeA(), { strategyId: entry.strategyId, itemKey: entry.key, actionId: 'done' });
    };

    await remind();
    expect(await finish()).toEqual({ status: 'done' });
    await remind();
    expect(await finish()).toEqual({ status: 'done' });
    expect((await service.get(scopeA())).entries).toEqual([]);
  });

  it('refuses an unknown action or strategy and records nothing', async () => {
    const service = serviceWith();
    const { id, input } = await spacedItem();
    await expect(service.act(scopeA(), { ...input, actionId: 'mute' })).rejects.toMatchObject({
      code: 'unknown_action',
    });
    await expect(service.act(scopeA(), { ...input, strategyId: 'platform.nothing' })).rejects.toMatchObject({
      code: 'briefing_strategy_not_found',
    });
    expect(await actionsRecorded()).toBe(0);
    expect((await scheduleRow(id))?.step).toBe(0);
  });

  it('runs the action of a module strategy', async () => {
    const service = serviceWith();
    const page = await entity();
    await fixtureDue(page);

    await service.act(scopeA(), {
      strategyId: 'fixture.due',
      itemKey: `fixtureDue:${page}:2026-12-11`,
      actionId: 'done',
    });

    expect((await service.get(scopeA())).entries).toEqual([]);
  });
});

describe('BriefingService counts', () => {
  const seedCounts = async () => {
    await seed(await entity(), { mode: 'daily' });
    await seed(await entity(), { mode: 'daily' });
    await seed(await entity(), { mode: 'spaced' });
    for (let i = 0; i < 4; i += 1) await inboxItem();
    await viewed(await entity('Terlupa'), 90, true);
  };

  it('sums digest items per section with the digest label', async () => {
    await seedCounts();
    expect(await serviceWith().digestCounts(scopeA())).toEqual({
      total: 7,
      sections: [
        { sectionId: 'platform.pinned', label: 'wajib dibaca', count: 2 },
        { sectionId: 'platform.review', label: 'review', count: 1 },
        { sectionId: 'platform.inbox', label: 'inbox', count: 4 },
      ],
    });
  });

  it('keeps a page in the digest when a timed reminder leads over one that has no notification of its own', async () => {
    const page = await entity();
    // The overdue timed reminder leads the merged entry and was already sent by itself.
    await seed(page, { mode: 'once', dueOn: '2026-12-10' });
    await asMigrator((client) => client.query(`UPDATE public.review_schedules SET remind_at_time = '09:00'`));
    await seed(page, { mode: 'once', origin: 'field:valid_until' });

    expect(await serviceWith().digestCounts(scopeA())).toEqual({
      total: 1,
      sections: [{ sectionId: 'platform.reminders', label: 'pengingat', count: 1 }],
    });
  });

  it('counts the entries left to handle in the badge, not the Inbox or Mungkin kamu lupa', async () => {
    await seedCounts();
    const service = serviceWith();
    expect((await service.get(scopeA())).entries).toHaveLength(5);
    // The Inbox has its own badge, so Hari ini does not count it twice.
    expect(await service.badge(scopeA())).toEqual({ remaining: 3 });
  });

  it('never logs titles or reasons', async () => {
    const destination = createMemoryDestination();
    const logger = createLogger({ level: 'debug', service: 'test', destination });
    await seed(await entity(SENTINEL), { mode: 'daily' });
    const broken = failing('broken', async () => {
      throw new Error(SENTINEL);
    });
    const stray = failing('stray', async (ctx) => [
      {
        key: `stray:one:${ctx.today}`,
        strategyId: 'stray.due',
        section: 'broken.due',
        reason: SENTINEL,
        priority: 0,
        actions: [],
        notify: 'digest',
      },
    ]);

    await serviceWith([broken, stray], { logger }).get(scopeA());

    expect(destination.text()).toContain('briefing strategy failed');
    // The logger censors a field called code, so the reason travels as errorCode.
    expect(destination.text()).toContain('"errorCode":"invalid_section"');
    expect(destination.text()).toContain('"errorCode":"error"');
    expect(destination.text()).not.toContain(SENTINEL);
  });
});

describe('BriefingService.digestCounts with a failing strategy', () => {
  const broken = () =>
    failing('broken', async () => {
      throw new Error('down');
    });

  it('refuses to call the day empty, and still counts what it could read', async () => {
    await expect(serviceWith([broken()]).digestCounts(scopeA())).rejects.toThrow('briefing is incomplete');
    await seed(await entity(), { mode: 'daily' });
    expect((await serviceWith([broken()]).digestCounts(scopeA())).total).toBe(1);
  });
});

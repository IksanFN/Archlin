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
import { createInboxAgingStrategy } from './inbox-aging';
import { createRediscoverStrategy } from './rediscover';

// 08:00 on Friday 11 December 2026 in Jakarta.
const NOW = new Date('2026-12-11T01:00:00.000Z');
const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);
const clock = new FakeClock(NOW);
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const inbox = createInboxAgingStrategy();
const rediscover = createRediscoverStrategy({ kinds: registry, ids: systemIds });

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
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

const collect = (strategy: ResurfacingStrategy) =>
  uow.read(scopeA(), async (tx) => strategy.collect(await ownerContext(tx, clock), tx));

const act = (strategy: ResurfacingStrategy, item: SurfaceItem, actionId: string) =>
  uow.write(scopeA(), async (tx) => strategy.act?.(item, actionId, await ownerContext(tx, clock), tx));

const entity = async (
  patch: { starred?: boolean; viewedDaysAgo?: number | null; createdDaysAgo?: number; space?: string } = {},
): Promise<string> => {
  const { id } = await uow.write(scopeA(), (tx) =>
    tree.create(tx, {
      kind: 'fixture.item',
      spaceId: patch.space ?? spaceId,
      parentId: null,
      title: 'Catatan',
      icon: null,
      placement: 'last',
    }),
  );
  const viewed = patch.viewedDaysAgo === undefined ? 90 : patch.viewedDaysAgo;
  await asMigrator((client) =>
    client.query(
      'UPDATE public.entities SET is_starred = $2, last_viewed_at = $3, created_at = $4 WHERE id = $1',
      [id, patch.starred ?? true, viewed === null ? null : daysAgo(viewed), daysAgo(patch.createdDaysAgo ?? 120)],
    ),
  );
  return id;
};

const link = (sourceId: string, targetId: string) =>
  asMigrator((client) =>
    client.query(
      `INSERT INTO public.links
         (id, owner_id, source_id, target_id, target_title, kind, resolved_by, snippet, position, created_at)
       VALUES ($1, $2, $3, $4, 'Catatan', 'wikilink', 'id', '', 0, now())`,
      [crypto.randomUUID(), ownerA, sourceId, targetId],
    ),
  );

const schedule = (entityId: string, dueOn: string) =>
  asMigrator((client) =>
    client.query(
      `INSERT INTO public.review_schedules (id, owner_id, entity_id, origin, mode, due_on, created_at, updated_at)
       VALUES ($1, $2, $3, 'manual', 'spaced', $4, now(), now())`,
      [crypto.randomUUID(), ownerA, entityId, dueOn],
    ),
  );

const captured = (
  status: 'new' | 'snoozed' | 'triaged',
  patch: { ageDays?: number; wakesInDays?: number; owner?: string } = {},
) =>
  asMigrator((client) =>
    client.query(
      `INSERT INTO public.inbox_items
         (id, owner_id, source_adapter, raw_text, parsed, status, snoozed_until, client_capture_id, request_hash,
          created_at, triaged_at)
       VALUES ($1, $2, 'quick', $3, '{"format":"plain"}', $4, $5, $6, repeat('a', 64), $7, $8)`,
      [
        crypto.randomUUID(),
        patch.owner ?? ownerA,
        status === 'triaged' ? '' : 'teks',
        status,
        status === 'snoozed' ? daysAgo(-(patch.wakesInDays ?? 1)) : null,
        crypto.randomUUID(),
        daysAgo(patch.ageDays ?? 1),
        status === 'triaged' ? NOW : null,
      ],
    ),
  );

const rediscovered = async () => (await collect(rediscover)).map((item) => item.entity?.id).sort();

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'inbox-rediscover-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  clock.set(NOW);
  await asMigrator(async (client) => {
    await client.query('DELETE FROM public.inbox_items');
    await client.query('DELETE FROM public.entities');
    await client.query('DELETE FROM public.spaces');
  });
  spaceId = (await uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Basis', icon: null }))).id;
});

describe('inbox aging strategy', () => {
  it('is one aggregate item counting new and due snoozed items, with how many are older than seven days', async () => {
    await captured('new', { ageDays: 8 });
    await captured('new');
    await captured('new');
    await captured('new', { ageDays: 6 });
    await captured('snoozed', { wakesInDays: -1 });
    await captured('snoozed', { ageDays: 30, wakesInDays: 2 });
    await captured('triaged', { ageDays: 30 });
    await captured('new', { owner: ownerB });

    expect(await collect(inbox)).toEqual([
      {
        key: 'inbox:2026-12-11',
        strategyId: 'platform.inboxAging',
        section: 'platform.inbox',
        reason: '5 item belum dirapikan · 1 lebih dari 7 hari',
        priority: 1,
        actions: [],
        notify: 'digest',
        count: 5,
      },
    ]);
  });

  it('is empty when the Inbox is', async () => {
    await captured('triaged');
    await captured('snoozed', { wakesInDays: 2 });
    expect(await collect(inbox)).toEqual([]);
  });
});

describe('rediscover strategy', () => {
  it('takes a starred page unseen for 61 days, not one seen 59 days ago', async () => {
    const old = await entity({ viewedDaysAgo: 61 });
    await entity({ viewedDaysAgo: 59 });
    await entity({ starred: false });
    const [item] = await collect(rediscover);
    expect(item).toMatchObject({
      key: `rediscover:${old}:2026-12-11`,
      strategyId: 'platform.rediscover',
      section: 'platform.rediscover',
      reason: 'Berbintang · terakhir dilihat 61 hari lalu',
      notify: 'none',
      actions: [{ id: 'mute', label: 'Jangan tampilkan lagi' }],
      entity: { id: old, kind: 'fixture.item' },
    });
    expect(await rediscovered()).toEqual([old]);
  });

  it('counts three linking pages, not two, and ages a never viewed page from its creation', async () => {
    const linked = await entity({ starred: false, viewedDaysAgo: null });
    const lesser = await entity({ starred: false });
    const sources = [
      await entity({ starred: false, viewedDaysAgo: 1 }),
      await entity({ starred: false, viewedDaysAgo: 1 }),
      await entity({ starred: false, viewedDaysAgo: 1 }),
    ];
    for (const source of sources) await link(source, linked);
    for (const source of sources.slice(0, 2)) await link(source, lesser);
    // Two links from one page, and a page linking itself, are not more pages.
    await link(sources[0] ?? '', lesser);
    await link(lesser, lesser);

    expect(await collect(rediscover)).toMatchObject([
      { entity: { id: linked }, reason: 'Ditautkan dari 3 halaman · belum pernah dibuka' },
    ]);

    await asMigrator((client) => client.query('UPDATE public.entities SET created_at = $2 WHERE id = $1', [linked, daysAgo(59)]));
    expect(await rediscovered()).toEqual([]);
  });

  it('stops counting a linking page that is in the Trash', async () => {
    const linked = await entity({ starred: false });
    const sources = [
      await entity({ starred: false, viewedDaysAgo: 1 }),
      await entity({ starred: false, viewedDaysAgo: 1 }),
      await entity({ starred: false, viewedDaysAgo: 1 }),
    ];
    for (const source of sources) await link(source, linked);
    expect(await rediscovered()).toEqual([linked]);
    await uow.write(scopeA(), (tx) => tree.trash(tx, sources[0] ?? ''));
    expect(await rediscovered()).toEqual([]);
  });

  it('takes a page with an upcoming schedule, and leaves out one due today', async () => {
    const upcoming = await entity({ starred: false });
    await schedule(upcoming, '2027-01-01');
    const due = await entity();
    await schedule(due, '2026-12-11');
    expect(await collect(rediscover)).toMatchObject([
      { entity: { id: upcoming }, reason: 'Punya jadwal review · terakhir dilihat 90 hari lalu' },
    ]);
  });

  it('leaves out pages in the Trash or an archived space, and ones acted on today', async () => {
    const kept = await entity();
    const trashed = await entity();
    await uow.write(scopeA(), (tx) => tree.trash(tx, trashed));
    const archive = await uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Arsip', icon: null }));
    await entity({ space: archive.id });
    await asMigrator((client) => client.query('UPDATE public.spaces SET archived_at = now() WHERE id = $1', [archive.id]));
    const handled = await entity();
    await asMigrator((client) =>
      client.query(
        `INSERT INTO public.briefing_actions (owner_id, day, item_key, strategy_id, action_id, entity_id, acted_at)
         VALUES ($1, '2026-12-11', 'daily:x:2026-12-11', 'platform.dailyPin', 'read', $2, now())`,
        [ownerA, handled],
      ),
    );
    expect(await rediscovered()).toEqual([kept]);
  });

  it('Jangan tampilkan lagi hides it for 90 days and it may return after', async () => {
    const page = await entity();
    const [item] = await collect(rediscover);
    if (!item) throw new Error('nothing to mute');
    await act(rediscover, item, 'mute');
    expect(await rediscovered()).toEqual([]);
    clock.set(new Date(NOW.getTime() + 89 * DAY_MS));
    expect(await rediscovered()).toEqual([]);
    clock.set(new Date(NOW.getTime() + 90 * DAY_MS));
    expect(await rediscovered()).toEqual([page]);

    // Muting again starts a new period.
    const [again] = await collect(rediscover);
    if (!again) throw new Error('nothing to mute');
    await act(rediscover, again, 'mute');
    expect(await rediscovered()).toEqual([]);
    const mutes = await asMigrator((client) =>
      client.query(`SELECT due_on::text, status, notify FROM public.review_schedules WHERE origin = 'rediscover_mute'`),
    );
    expect(mutes.rows).toEqual([{ due_on: '2027-06-09', status: 'done', notify: false }]);
  });

  it('refuses an unknown action', async () => {
    await entity();
    const [item] = await collect(rediscover);
    if (!item) throw new Error('nothing collected');
    await expect(act(rediscover, item, 'done')).rejects.toMatchObject({ code: 'unknown_action' });
  });

  it('shows at most three, the same three all day', async () => {
    for (let i = 0; i < 6; i += 1) await entity();
    const morning = await rediscovered();
    expect(morning).toHaveLength(3);
    clock.set(new Date(NOW.getTime() + 10 * 3_600_000));
    expect(await rediscovered()).toEqual(morning);
  });
});

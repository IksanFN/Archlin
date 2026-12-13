import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildRegistry, systemIds } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock, noopLogger } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSpaceService, createTreeService } from '../entities';
import { createEventPublisher } from '../events';
import { PLATFORM_EVENTS } from '../platform-events';
import { createNotificationMaintenanceTask } from './maintenance-task';

// 08:00 on Friday 11 December 2026 in Jakarta.
const NOW = new Date('2026-12-11T01:00:00.000Z');
const DAY_MS = 86_400_000;
const clock = new FakeClock(NOW);
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });

let urls: TestDbUrls;
let ownerA: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;

const scope = () => issueOwnerScope(ownerA);

const asMigrator = async <T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.end();
  }
};

const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * DAY_MS);

const intent = (itemKey: string, kind: string, age: number) =>
  asMigrator(
    `insert into public.notification_intents
       (owner_id, item_key, kind, title, body, url, ttl_seconds, deliver_after, created_at)
     values ($1, $2, $3, 'Judul', 'Isi', '/', 300, $4, $4)`,
    [ownerA, itemKey, kind, daysAgo(age)],
  );

const schedule = async (entityId: string, origin: string, status: 'active' | 'done'): Promise<string> => {
  const id = systemIds.uuidv7();
  await asMigrator(
    `insert into public.review_schedules
       (id, owner_id, entity_id, origin, mode, due_on, remind_at_time, status, created_at, updated_at)
     values ($1, $2, $3, $4, 'once', '2026-09-01', '09:00', $5, $6, $6)`,
    [id, ownerA, entityId, origin, status, daysAgo(101)],
  );
  return id;
};

const action = (day: string) =>
  asMigrator(
    `insert into public.briefing_actions (owner_id, day, item_key, strategy_id, action_id, acted_at)
     values ($1, $2, $3, 'platform.dailyPin', 'read', now())`,
    [ownerA, day, `daily:x:${day}`],
  );

beforeAll(async () => {
  ({ urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'maintenance-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
});
afterAll(async () => {
  await db.destroy();
});

describe('createNotificationMaintenanceTask', () => {
  it('removes notification rows older than 90 days and briefing actions older than 30 days and keeps newer ones', async () => {
    const spaceId = (await uow.write(scope(), (tx) => spaces.create(tx, { name: 'Basis', icon: null }))).id;
    const page = (
      await uow.write(scope(), (tx) =>
        tree.create(tx, { kind: 'fixture.item', spaceId, parentId: null, title: 'Catatan', icon: null, placement: 'last' }),
      )
    ).id;
    const waiting = await schedule(page, 'manual', 'active');
    const closed = await schedule(page, 'field:due', 'done');

    await intent('digest:2026-09-11', 'digest', 91);
    await intent('digest:2026-09-13', 'digest', 89);
    // Still due and unanswered: deleting it would send the reminder all over again.
    await intent(`once:${waiting}:2026-09-01`, 'reminder', 100);
    await intent(`once:${closed}:2026-09-01`, 'reminder', 100);
    await asMigrator(
      `insert into public.delivery_log (id, owner_id, item_key, channel, target_id, status, created_at, updated_at)
       values ($1, $2, 'digest:2026-09-11', 'email', 'email', 'gone', now(), now())`,
      [systemIds.uuidv7(), ownerA],
    );
    await action('2026-11-10');
    await action('2026-11-11');
    await action('2026-12-11');

    const task = createNotificationMaintenanceTask({ uow, clock, logger: noopLogger });
    expect(task).toMatchObject({ id: 'platform.notificationMaintenance', intervalMs: 3_600_000 });
    await task.run(scope(), new AbortController().signal);

    expect((await asMigrator<{ item_key: string }>('select item_key from public.notification_intents order by item_key')).map((r) => r.item_key)).toEqual([
      'digest:2026-09-13',
      `once:${waiting}:2026-09-01`,
    ]);
    expect(await asMigrator('select 1 from public.delivery_log')).toEqual([]);
    expect((await asMigrator<{ day: string }>('select day::text as day from public.briefing_actions order by day')).map((r) => r.day)).toEqual([
      '2026-11-11',
      '2026-12-11',
    ]);
  });
});

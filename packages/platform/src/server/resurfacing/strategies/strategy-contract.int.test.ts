import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { ResurfacingStrategy } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { resurfacingStrategyContract } from '@archlin/testing/contracts';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock } from '@archlin/testing/fakes';
import { fixtureDueStrategy, fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import pg from 'pg';
import { afterAll, beforeAll } from 'vitest';
import { createSpaceService, createTreeService } from '../../entities';
import { createEventPublisher } from '../../events';
import { PLATFORM_EVENTS } from '../../platform-events';
import { platformStrategies } from '../briefing-service';
import { ownerContext } from '../owner-context';
import { PLATFORM_SECTIONS } from '../sections';

// 08:00 on Friday 11 December 2026 in Jakarta.
const clock = new FakeClock(new Date('2026-12-11T01:00:00.000Z'));
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const registeredSections = [...PLATFORM_SECTIONS, ...registry.briefingSections].map((section) => section.id);

let urls: TestDbUrls;
let ownerA: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;

const scope = () => issueOwnerScope(ownerA);

const query = async (text: string, values: unknown[] = []): Promise<void> => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    await client.query(text, values);
  } finally {
    await client.end();
  }
};

beforeAll(async () => {
  ({ urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'strategy-contract-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
});

afterAll(async () => {
  await db.destroy();
});

// One fresh page per seed, so a strategy that picks a few cannot leave the new one out.
const freshPage = async (): Promise<string> => {
  await query('DELETE FROM public.inbox_items');
  await query('DELETE FROM public.entities');
  await query('DELETE FROM public.spaces');
  const space = await uow.write(scope(), (tx) => spaces.create(tx, { name: 'Basis', icon: null }));
  const page = await uow.write(scope(), (tx) =>
    tree.create(tx, { kind: 'fixture.item', spaceId: space.id, parentId: null, title: 'Catatan', icon: null, placement: 'last' }),
  );
  return page.id;
};

const scheduled = (mode: 'once' | 'daily' | 'spaced') => async () => {
  const entityId = await freshPage();
  await query(
    `INSERT INTO public.review_schedules (id, owner_id, entity_id, origin, mode, due_on, created_at, updated_at)
     VALUES ($1, $2, $3, 'manual', $4, '2026-12-11', now(), now())`,
    [crypto.randomUUID(), ownerA, entityId, mode],
  );
  return { entityId };
};

const seeds: Record<string, () => Promise<{ entityId: string | null }>> = {
  'platform.onceReminder': scheduled('once'),
  'platform.dailyPin': scheduled('daily'),
  'platform.spacedReview': scheduled('spaced'),
  'platform.inboxAging': async () => {
    await query('DELETE FROM public.inbox_items');
    await query(
      `INSERT INTO public.inbox_items
         (id, owner_id, source_adapter, raw_text, parsed, status, client_capture_id, request_hash, created_at)
       VALUES ($1, $2, 'quick', 'teks', '{"format":"plain"}', 'new', $3, repeat('a', 64), now())`,
      [crypto.randomUUID(), ownerA, crypto.randomUUID()],
    );
    return { entityId: null };
  },
  'platform.rediscover': async () => {
    const entityId = await freshPage();
    await query(`UPDATE public.entities SET is_starred = true, created_at = '2026-01-01' WHERE id = $1`, [entityId]);
    return { entityId };
  },
  'fixture.due': async () => {
    const entityId = await freshPage();
    await query(`INSERT INTO public.fixture_item_due (owner_id, entity_id, due_on) VALUES ($1, $2, '2026-12-11')`, [
      ownerA,
      entityId,
    ]);
    return { entityId };
  },
};

const strategies: ResurfacingStrategy[] = [
  ...platformStrategies({ kinds: registry, ids: systemIds }),
  fixtureDueStrategy,
];

for (const strategy of strategies) {
  resurfacingStrategyContract(strategy.id, async () => ({
    uow,
    scope: scope(),
    strategy,
    registeredSections,
    context: () => uow.read(scope(), (tx) => ownerContext(tx, clock)),
    seedDue: () => {
      const seed = seeds[strategy.id];
      if (!seed) throw new Error(`No seed for ${strategy.id}`);
      return seed();
    },
    trash: async (entityId) => {
      await uow.write(scope(), (tx) => tree.trash(tx, entityId));
    },
  }));
}

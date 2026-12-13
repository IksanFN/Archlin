import { qualifiedMigrationNames } from '@archlin/db/migrations';
import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildRegistry, systemClock, systemIds } from '@archlin/kernel';
import type { Clock, EventPublisher, Logger, OwnerScope } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import type { EmbeddingStatus } from '@archlin/platform/contracts';
import { platformMigrations } from '@archlin/platform/migrations';
import {
  BLOB_GC_GRACE_MS,
  bootstrapQueue,
  createEventPublisher,
  createSpaceService,
  createTreeService,
  entityCreated,
  entityDeleted,
  entityMoved,
  entityRestored,
  entityUpdated,
} from '@archlin/platform/server';
import type { PeriodicTask, TreeService } from '@archlin/platform/server';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createInMemoryStorage, FakeClock, noopLogger } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule, fixturePinged } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPgBossQueue } from './pg-boss-queue';
import { createWorkerRuntime } from './runtime';

const AGGREGATE = '00000000-0000-7000-8000-00000000aaaa';
const KIND = 'fixture.item';
const DAY_MS = 24 * 60 * 60 * 1000;
const REAL_MIGRATIONS = qualifiedMigrationNames([platformMigrations, fixtureMigrations]);
const TREE_EVENTS = [entityCreated, entityUpdated, entityMoved, entityDeleted, entityRestored];

function makeTree(clock: Clock): { spaces: ReturnType<typeof createSpaceService>; tree: TreeService } {
  const registry = buildRegistry([fixtureModule], TREE_EVENTS);
  const publisher = createEventPublisher({ registry, ids: systemIds, clock });
  return {
    spaces: createSpaceService({ registry, ids: systemIds, clock }),
    tree: createTreeService({ registry, publisher, clock, ids: systemIds }),
  };
}

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let scopeA: OwnerScope;
let scopeB: OwnerScope;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let publisher: EventPublisher;
let defaultTree: TreeService;
let boss: PgBoss;
let runtime: ReturnType<typeof createWorkerRuntime>;
let bossErrors: unknown[];
let expectedMigrations: string[];

const listOwnerIds = async (): Promise<string[]> => {
  const { rows } = await sql<{ id: string }>`select public.auth_list_owner_ids() as id`.execute(db);
  return rows.map((row) => row.id);
};

async function asMigrator<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<pg.QueryResult<T>> {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    return await client.query<T>(text, params);
  } finally {
    await client.end();
  }
}

const pingCount = async (): Promise<number> =>
  (await asMigrator<{ n: number }>('select coalesce(sum(received_count), 0)::int as n from public.fixture_pings where owner_id = $1', [ownerA]))
    .rows[0]?.n ?? 0;

const publishPing = () =>
  uow.write(scopeA, (tx) =>
    publisher.publish({ definition: fixturePinged, aggregateId: AGGREGATE, aggregateRevision: 1, payload: { note: 'hi' } }, tx),
  );

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  scopeA = issueOwnerScope(ownerA);
  scopeB = issueOwnerScope(ownerB);
  await bootstrapQueue({ connectionString: urls.migrator, logger: noopLogger });
  db = createDatabase({ connectionString: urls.app, applicationName: 'worker-runtime-test', max: 6 });
  uow = createOwnerUnitOfWork(db);
  const registry = buildRegistry([fixtureModule]);
  publisher = createEventPublisher({ registry, ids: systemIds, clock: systemClock });
  defaultTree = makeTree(systemClock).tree;
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  await asMigrator('truncate public.outbox_events, public.fixture_pings, public.fixture_audit, public.fixture_sync_marks, public.fixture_switches, public.worker_status cascade');
  // Same connection settings the production worker uses: cortex_app, no migration, no schema creation.
  boss = new PgBoss({
    connectionString: urls.app,
    schema: 'pgboss',
    application_name: 'archlin-worker-test',
    migrate: false,
    createSchema: false,
    schedule: false,
    supervise: true,
  });
  bossErrors = [];
  boss.on('error', (error) => bossErrors.push(error));
  expectedMigrations = [...REAL_MIGRATIONS];
  runtime = createWorkerRuntime({
    db,
    uow,
    registry: buildRegistry([fixtureModule]),
    queue: createPgBossQueue(boss),
    clock: systemClock,
    logger: noopLogger,
    expectedMigrations,
    pollIntervalMs: 200,
    sweepIntervalMs: 2000,
    schemaPollMs: 200,
    tree: defaultTree,
    listOwnerIds,
    files: createInMemoryStorage(systemClock),
    tasks: [],
  });
});

afterEach(async () => {
  await runtime.stop();
});

describe('worker runtime', () => {
  it('processes an event published in a committed transaction within ten seconds', async () => {
    await runtime.start();
    await publishPing();
    await expect.poll(pingCount, { timeout: 10_000, interval: 250 }).toBe(1);
  });

  it('never processes an event whose transaction rolled back', async () => {
    await runtime.start();
    await expect(
      uow.write(scopeA, async (tx) => {
        await publisher.publish({ definition: fixturePinged, aggregateId: AGGREGATE, aggregateRevision: 1, payload: { note: 'x' } }, tx);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await pingCount()).toBe(0);
  });

  it('runs as cortex_app without pg-boss permission errors', async () => {
    await runtime.start();
    await publishPing();
    await expect.poll(pingCount, { timeout: 10_000, interval: 250 }).toBe(1);
    // Give the supervisor a moment to run its first maintenance pass under the app role.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(bossErrors).toEqual([]);
  });

  it('waits for pending migrations before processing', async () => {
    expectedMigrations.push('fixture:299901010000_not_applied_yet');
    const started = runtime.start();
    await publishPing();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await pingCount()).toBe(0);

    expectedMigrations.pop();
    await started;
    await expect.poll(pingCount, { timeout: 10_000, interval: 250 }).toBe(1);
  });

  it('refuses to run against a schema newer than this build', async () => {
    await asMigrator(`insert into kysely_migration (name, timestamp) values ('fixture:299901010000_from_the_future', now()::text)`);
    try {
      await expect(runtime.start()).rejects.toThrow(/unknown migrations/i);
    } finally {
      await asMigrator(`delete from kysely_migration where name = 'fixture:299901010000_from_the_future'`);
    }
  });

  it('purges expired trash for every owner', async () => {
    const clock = new FakeClock(new Date('2026-11-12T00:00:00.000Z'));
    const { spaces, tree } = makeTree(clock);

    const plant = (scope: OwnerScope, name: string) =>
      uow.write(scope, async (tx) => {
        const space = await spaces.create(tx, { name, icon: null });
        const entity = await tree.create(tx, {
          kind: KIND,
          spaceId: space.id,
          parentId: null,
          title: name,
          icon: null,
          placement: 'last',
        });
        await tree.trash(tx, entity.id);
        return entity.id;
      });

    const rootA = await plant(scopeA, 'Sampah A');
    const rootB = await plant(scopeB, 'Sampah B');
    clock.advance(31 * DAY_MS);

    runtime = createWorkerRuntime({
      db,
      uow,
      registry: buildRegistry([fixtureModule]),
      queue: createPgBossQueue(boss),
      clock,
      logger: noopLogger,
      expectedMigrations,
      pollIntervalMs: 200,
      sweepIntervalMs: 2000,
      schemaPollMs: 200,
      tree,
      listOwnerIds,
      files: createInMemoryStorage(systemClock),
      trashPurgeIntervalMs: 50,
      tasks: [],
    });
    await runtime.start();

    await expect
      .poll(
        async () => {
          const [a, b] = await Promise.all([
            uow.read(scopeA, (tx) => tree.get(tx, rootA)).then(
              () => true,
              () => false,
            ),
            uow.read(scopeB, (tx) => tree.get(tx, rootB)).then(
              () => true,
              () => false,
            ),
          ]);
          return a || b;
        },
        { timeout: 10_000, interval: 50 },
      )
      .toBe(false);
  });

  it('sweeps staging files a day old or older on its own interval', async () => {
    const clock = new FakeClock(new Date());
    const storage = createInMemoryStorage(clock);
    await storage.stage(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('tertinggal'));
          controller.close();
        },
      }),
      { maxBytes: 100 },
    );
    clock.advance(BLOB_GC_GRACE_MS + 1000);
    const cutoffs: Date[] = [];
    const files = {
      ...storage,
      sweepStaging: async (olderThan: Date) => {
        cutoffs.push(olderThan);
        return storage.sweepStaging(olderThan);
      },
    };
    runtime = createWorkerRuntime({
      db,
      uow,
      registry: buildRegistry([fixtureModule]),
      queue: createPgBossQueue(boss),
      clock,
      logger: noopLogger,
      expectedMigrations,
      pollIntervalMs: 200,
      sweepIntervalMs: 2000,
      schemaPollMs: 200,
      tree: defaultTree,
      listOwnerIds,
      files,
      stagingSweepIntervalMs: 50,
      tasks: [],
    });
    await runtime.start();
    await expect.poll(() => cutoffs.length, { timeout: 10_000, interval: 50 }).toBeGreaterThan(0);
    expect(cutoffs[0]?.getTime()).toBe(clock.now().getTime() - BLOB_GC_GRACE_MS);
    expect(await storage.sweepStaging(new Date(clock.now().getTime() + 1))).toBe(0);
  });

  it('a periodic task runs for every owner and an error for one owner does not stop the others', async () => {
    const seen: string[] = [];
    const logs: Record<string, unknown>[] = [];
    const capture: Logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: (obj) => void logs.push({ ...obj, level: 50 }),
      child: () => capture,
    };
    const task: PeriodicTask = {
      id: 'test.probe',
      intervalMs: 50,
      run: async (owner) => {
        seen.push(owner.ownerId);
        if (owner.ownerId === ownerA) throw new Error('boom');
      },
    };
    runtime = createWorkerRuntime({
      db,
      uow,
      registry: buildRegistry([fixtureModule]),
      queue: createPgBossQueue(boss),
      clock: systemClock,
      logger: capture,
      expectedMigrations,
      pollIntervalMs: 200,
      sweepIntervalMs: 2000,
      schemaPollMs: 200,
      tree: defaultTree,
      listOwnerIds,
      files: createInMemoryStorage(systemClock),
      tasks: [task],
    });
    await runtime.start();
    await expect.poll(() => new Set(seen), { timeout: 10_000, interval: 50 }).toEqual(new Set([ownerA, ownerB]));
    expect(logs.some((line) => line.task === 'test.probe' && line.level === 50)).toBe(true);
  });

  const heartbeatRuntime = (
    heartbeat: () => { embedding: EmbeddingStatus; modelKey: string | null; notifyChannels: readonly ('webpush' | 'email')[] },
    logger: Logger = noopLogger,
  ) =>
    createWorkerRuntime({
      db,
      uow,
      registry: buildRegistry([fixtureModule]),
      queue: createPgBossQueue(boss),
      clock: systemClock,
      logger,
      expectedMigrations,
      pollIntervalMs: 200,
      sweepIntervalMs: 2000,
      schemaPollMs: 200,
      tree: defaultTree,
      listOwnerIds,
      files: createInMemoryStorage(systemClock),
      tasks: [],
      heartbeat,
      heartbeatIntervalMs: 50,
    });

  const heartbeatRow = async () =>
    (
      await asMigrator<{ started_at: Date; seen_at: Date; embedding_status: string; model_key: string | null }>(
        'select started_at, seen_at, embedding_status, model_key from public.worker_status',
      )
    ).rows[0];

  it('writes a heartbeat at start and keeps it fresh', async () => {
    let embedding: EmbeddingStatus = 'loading';
    runtime = heartbeatRuntime(() => ({ embedding, modelKey: 'fake@1/fp32', notifyChannels: [] }));
    await runtime.start();
    const first = await heartbeatRow();
    expect(first).toMatchObject({ model_key: 'fake@1/fp32' });

    embedding = 'ready';
    await expect.poll(async () => (await heartbeatRow())?.embedding_status, { timeout: 10_000, interval: 50 }).toBe('ready');
    const later = await heartbeatRow();
    expect(later?.seen_at.getTime()).toBeGreaterThan(first?.seen_at.getTime() ?? Infinity);
    expect(later?.started_at).toEqual(first?.started_at);
  });

  it('the heartbeat records the notify channels the worker can send', async () => {
    let notifyChannels: ('webpush' | 'email')[] = ['webpush', 'email'];
    runtime = heartbeatRuntime(() => ({ embedding: 'off', modelKey: null, notifyChannels }));
    const channels = async () =>
      (await asMigrator<{ notify_channels: string[] }>('select notify_channels from public.worker_status')).rows[0]?.notify_channels;
    await runtime.start();
    expect(await channels()).toEqual(['webpush', 'email']);

    notifyChannels = [];
    await expect.poll(channels, { timeout: 10_000, interval: 50 }).toEqual([]);
  });

  it('keeps running and logs when a heartbeat cannot be written', async () => {
    const logs: Record<string, unknown>[] = [];
    const capture: Logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: (obj) => void logs.push({ ...obj }),
      child: () => capture,
    };
    let broken = true;
    runtime = heartbeatRuntime(() => {
      if (broken) throw new Error('no status');
      return { embedding: 'off', modelKey: null, notifyChannels: [] };
    }, capture);
    await runtime.start();
    expect(logs.some((line) => line.loop === 'heartbeat')).toBe(true);

    broken = false;
    await expect.poll(heartbeatRow, { timeout: 10_000, interval: 50 }).toMatchObject({ embedding_status: 'off', model_key: null });
  });
});

import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createFakeEmbeddingProvider, FakeClock } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule, fixturePinged } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FAILURES_SHOWN, WORKER_STALE_MS } from '../../contracts';
import { createEventPublisher, createSpaceService, createTreeService, PLATFORM_EVENTS } from '..';
import { createDisabledEmbeddingProvider, embeddingGeneration, platformHandlers, createSearchIndexer } from '../search';
import { createSystemStatusService, writeWorkerHeartbeat } from '.';
import type { SystemStatusService } from '.';

const ITEM = 'fixture.item';
const RECORD_PING = 'fixture.recordPing';
const RECORD_AUDIT = 'fixture.recordAudit';
const NOW = new Date('2026-11-27T08:00:00.000Z');
const AGGREGATE = '00000000-0000-7000-8000-00000000aaaa';
const MODEL_KEY = 'fake@1/fp32';

const clock = new FakeClock(NOW);
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS, platformHandlers({ clock }));
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const indexer = createSearchIndexer({ registry, clock });

describe('system status service', () => {
  let urls: TestDbUrls;
  let ownerA: string;
  let ownerB: string;
  let appDb: ReturnType<typeof createDatabase>;
  let backupDb: ReturnType<typeof createDatabase>;
  let uow: ReturnType<typeof createOwnerUnitOfWork>;
  let provider: ReturnType<typeof createFakeEmbeddingProvider>;
  let service: SystemStatusService;
  let spaceId: string;

  const scope = () => issueOwnerScope(ownerA);
  const write = <T>(fn: (tx: WriteTx) => Promise<T>): Promise<T> => uow.write(scope(), fn);
  const status = () => service.read(scope());

  async function asMigrator<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
    const client = new pg.Client({ connectionString: urls.migrator });
    await client.connect();
    try {
      return (await client.query<T>(text, params)).rows;
    } finally {
      await client.end();
    }
  }

  const createItem = (title: string): Promise<string> =>
    write(async (tx) => (await tree.create(tx, { kind: ITEM, spaceId, parentId: null, title, icon: null, placement: 'last' })).id);

  const markEmbedded = (entityId: string, generation = embeddingGeneration(MODEL_KEY)) =>
    asMigrator('update public.search_documents set embedded_seq = embed_seq, embed_generation = $2 where entity_id = $1', [
      entityId,
      generation,
    ]);

  const failEmbedding = (entityId: string, requestedAt: Date = clock.now()) =>
    asMigrator(
      `update public.search_documents set embed_error = 'provider_failed', embed_attempts = 5, embed_requested_at = $2
       where entity_id = $1`,
      [entityId, requestedAt],
    );

  const publishPing = async (): Promise<string> => {
    await write((tx) =>
      publisher.publish({ definition: fixturePinged, aggregateId: AGGREGATE, aggregateRevision: 1, payload: { note: 'hi' } }, tx),
    );
    const [row] = await asMigrator<{ event_id: string }>(
      `select event_id from public.outbox_events where type = 'fixture.pinged' order by occurred_at desc, event_id desc limit 1`,
    );
    if (row === undefined) throw new Error('no ping was published');
    return row.event_id;
  };

  const markBlocked = (eventId: string, handlerId: string) =>
    asMigrator(
      `update public.outbox_deliveries set status = 'blocked', attempts = 10, last_error_code = 'max_attempts', enqueued_at = $3
       where event_id = $1 and handler_id = $2`,
      [eventId, handlerId, clock.now()],
    );

  const delivery = async (eventId: string, handlerId: string) =>
    (
      await asMigrator<{
        status: string;
        attempts: number;
        next_attempt_at: Date;
        enqueued_at: Date | null;
        last_error_code: string | null;
      }>(
        `select status, attempts, next_attempt_at, enqueued_at, last_error_code from public.outbox_deliveries
         where event_id = $1 and handler_id = $2`,
        [eventId, handlerId],
      )
    )[0];

  const embedState = async (entityId: string) =>
    (
      await asMigrator<{ embed_error: string | null; embed_attempts: number; embed_requested_at: Date }>(
        'select embed_error, embed_attempts, embed_requested_at from public.search_documents where entity_id = $1',
        [entityId],
      )
    )[0];

  beforeAll(async () => {
    ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
    appDb = createDatabase({ connectionString: urls.app, applicationName: 'system-status-test', max: 4 });
    backupDb = createDatabase({ connectionString: urls.backup, applicationName: 'system-status-backup-test', max: 1 });
    uow = createOwnerUnitOfWork(appDb);
  });

  afterAll(async () => {
    await appDb.destroy();
    await backupDb.destroy();
  });

  beforeEach(async () => {
    clock.set(NOW);
    await asMigrator('truncate public.outbox_events, public.worker_status, public.backup_runs, public.blobs cascade');
    await asMigrator('delete from public.entities');
    await asMigrator('delete from public.spaces');
    provider = createFakeEmbeddingProvider();
    service = createSystemStatusService({ uow, provider, indexer, clock });
    spaceId = (await write((tx) => spaces.create(tx, { name: 'Kerja', icon: null }))).id;
  });

  it('reports a worker that was never seen, then running, then stale', async () => {
    expect((await status()).worker).toEqual({ state: 'never_seen', seenAt: null, startedAt: null, embedding: null });

    await writeWorkerHeartbeat(appDb, { startedAt: clock.now(), now: clock.now(), embedding: 'ready', modelKey: MODEL_KEY, notifyChannels: [] });
    clock.advance(WORKER_STALE_MS);
    expect((await status()).worker).toEqual({
      state: 'running',
      seenAt: NOW.toISOString(),
      startedAt: NOW.toISOString(),
      embedding: 'ready',
    });

    clock.advance(1);
    expect((await status()).worker).toEqual({
      state: 'stale',
      seenAt: NOW.toISOString(),
      startedAt: NOW.toISOString(),
      embedding: 'unknown',
    });
  });

  it('keeps one worker row and replaces it with the newest heartbeat', async () => {
    await writeWorkerHeartbeat(appDb, { startedAt: NOW, now: NOW, embedding: 'loading', modelKey: MODEL_KEY, notifyChannels: [] });
    const later = new Date(NOW.getTime() + 60_000);
    await writeWorkerHeartbeat(appDb, { startedAt: later, now: later, embedding: 'off', modelKey: null, notifyChannels: [] });

    expect(await asMigrator('select id, model_key from public.worker_status')).toEqual([{ id: 'worker', model_key: null }]);
    expect((await status()).worker).toMatchObject({ startedAt: later.toISOString(), seenAt: later.toISOString(), embedding: 'off' });
  });

  it('counts documents, embedded, pending, failed and truncated for live entities only', async () => {
    const embedded = await createItem('Satu');
    const pending = await createItem('Dua');
    const failed = await createItem('Tiga');
    const trashed = await createItem('Dibuang');
    await markEmbedded(embedded);
    await failEmbedding(failed);
    await failEmbedding(trashed);
    await asMigrator('update public.search_documents set body_truncated = true where entity_id = any($1::uuid[])', [[pending, trashed]]);
    await write((tx) => tree.trash(tx, trashed));

    const report = await status();
    expect(report.checkedAt).toBe(NOW.toISOString());
    expect(report.search).toEqual({
      webModel: 'ready',
      modelKey: MODEL_KEY,
      documents: 3,
      embedded: 1,
      pending: 1,
      failed: 1,
      truncated: 1,
      coverage: 1 / 3,
    });
    expect(report.failures.map((failure) => (failure.kind === 'embedding' ? failure.entityId : failure.kind))).toEqual([failed]);
  });

  it('does not count a vector of another generation, and reports no coverage without documents or a model', async () => {
    expect((await status()).search).toMatchObject({ documents: 0, coverage: null });

    await markEmbedded(await createItem('Lama'), 'old@0/fp32/c1');
    expect((await status()).search).toMatchObject({ documents: 1, embedded: 0, pending: 0, coverage: 0 });

    const withoutModel = createSystemStatusService({ uow, provider: createDisabledEmbeddingProvider(384), indexer, clock });
    expect((await withoutModel.read(scope())).search).toMatchObject({
      webModel: 'off',
      modelKey: null,
      documents: 1,
      embedded: 0,
      coverage: null,
    });
  });

  it('lists blocked deliveries and failed embeddings, newest first, then dismisses and retries them', async () => {
    const itemId = await createItem('Catatan gagal');
    const eventId = await publishPing();
    await markBlocked(eventId, RECORD_PING);
    await failEmbedding(itemId, new Date(NOW.getTime() + 1000));

    expect((await status()).failures).toEqual([
      {
        kind: 'embedding',
        entityId: itemId,
        title: 'Catatan gagal',
        errorCode: 'provider_failed',
        attempts: 5,
        requestedAt: new Date(NOW.getTime() + 1000).toISOString(),
      },
      {
        kind: 'delivery',
        eventId,
        handlerId: RECORD_PING,
        eventType: 'fixture.pinged',
        errorCode: 'max_attempts',
        attempts: 10,
        createdAt: NOW.toISOString(),
      },
    ]);

    clock.advance(60_000);
    await write((tx) => service.dismissDelivery(tx, { eventId, handlerId: RECORD_PING }));
    await write((tx) => service.retryEmbedding(tx, { entityId: itemId }));

    expect((await status()).failures).toEqual([]);
    expect(await delivery(eventId, RECORD_PING)).toMatchObject({ status: 'dismissed', last_error_code: 'max_attempts' });
    expect(await embedState(itemId)).toEqual({ embed_error: null, embed_attempts: 0, embed_requested_at: clock.now() });
    for (const attempt of [
      () => write((tx) => service.retryDelivery(tx, { eventId, handlerId: RECORD_PING })),
      () => write((tx) => service.dismissDelivery(tx, { eventId, handlerId: RECORD_PING })),
      () => write((tx) => service.retryEmbedding(tx, { entityId: itemId })),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ kind: 'not_found', code: 'failure_not_found' });
    }
  });

  it('makes a retried delivery due again from a clean slate, only for its owner', async () => {
    const eventId = await publishPing();
    await markBlocked(eventId, RECORD_PING);
    clock.advance(60_000);
    const ref = { eventId, handlerId: RECORD_PING };

    await expect(uow.write(issueOwnerScope(ownerB), (tx) => service.retryDelivery(tx, ref))).rejects.toMatchObject({
      code: 'failure_not_found',
    });
    await write((tx) => service.retryDelivery(tx, ref));

    expect(await delivery(eventId, RECORD_PING)).toEqual({
      status: 'ready',
      attempts: 0,
      next_attempt_at: clock.now(),
      enqueued_at: null,
      last_error_code: null,
    });
  });

  it('does not retry the embedding of a trashed entity', async () => {
    const itemId = await createItem('Dibuang');
    await failEmbedding(itemId);
    await write((tx) => tree.trash(tx, itemId));

    await expect(write((tx) => service.retryEmbedding(tx, { entityId: itemId }))).rejects.toMatchObject({
      code: 'failure_not_found',
    });
    expect(await embedState(itemId)).toMatchObject({ embed_error: 'provider_failed' });
  });

  it('retries every listed failure at once and leaves dismissed and trashed ones alone', async () => {
    const live = await createItem('Hidup');
    const trashed = await createItem('Dibuang');
    const eventId = await publishPing();
    await markBlocked(eventId, RECORD_PING);
    await markBlocked(eventId, RECORD_AUDIT);
    const dismissed = await publishPing();
    await markBlocked(dismissed, RECORD_PING);
    await write((tx) => service.dismissDelivery(tx, { eventId: dismissed, handlerId: RECORD_PING }));
    await failEmbedding(live);
    await failEmbedding(trashed);
    await write((tx) => tree.trash(tx, trashed));

    expect(await write((tx) => service.retryAllFailures(tx))).toEqual({ deliveries: 2, embeddings: 1 });
    expect((await status()).failures).toEqual([]);
    expect(await delivery(dismissed, RECORD_PING)).toMatchObject({ status: 'dismissed' });
    expect(await embedState(trashed)).toMatchObject({ embed_error: 'provider_failed' });
  });

  it('shows only the newest failures', async () => {
    const itemId = await createItem('Terbaru');
    const eventId = await publishPing();
    await markBlocked(eventId, RECORD_PING);
    await asMigrator(
      `insert into public.outbox_events (owner_id, event_id, type, schema_version, aggregate_id, aggregate_revision, occurred_at, payload)
       select $1, gen_random_uuid(), 'fixture.pinged', 1, $2, 1, $3, '{"note":"x"}'::jsonb from generate_series(1, $4::int)`,
      [ownerA, AGGREGATE, NOW, FAILURES_SHOWN],
    );
    await asMigrator(
      `insert into public.outbox_deliveries (owner_id, event_id, handler_id, status, next_attempt_at, last_error_code, created_at)
       select owner_id, event_id, $1, 'blocked', $2, 'max_attempts', $3 from public.outbox_events e
       where not exists (select 1 from public.outbox_deliveries d where d.event_id = e.event_id)
         and e.type = 'fixture.pinged'`,
      [RECORD_PING, NOW, new Date(NOW.getTime() + 1000)],
    );
    await failEmbedding(itemId, new Date(NOW.getTime() + 2000));

    const { failures } = await status();
    expect(failures).toHaveLength(FAILURES_SHOWN);
    expect(failures[0]).toMatchObject({ kind: 'embedding', entityId: itemId });
    expect(failures.some((failure) => failure.kind === 'delivery' && failure.eventId === eventId)).toBe(false);
  });

  it('reports outbox backlog, storage and the latest backup', async () => {
    expect(await status()).toMatchObject({
      outbox: { pending: 0, oldestPendingAt: null, blocked: 0 },
      storage: { fileBytes: 0, fileCount: 0 },
      backup: { lastFinishedAt: null, lastSizeBytes: null },
    });

    const first = await publishPing();
    clock.advance(60_000);
    const second = await publishPing();
    await asMigrator(`update public.outbox_deliveries set status = 'enqueued', enqueued_at = $2 where event_id = $1`, [first, clock.now()]);
    await markBlocked(second, RECORD_AUDIT);
    await asMigrator(
      `insert into public.blobs (owner_id, sha256, size, created_at)
       values ($1, repeat('a', 64), 1000, now()), ($1, repeat('b', 64), 234, now()), ($2, repeat('c', 64), 5, now())`,
      [ownerA, ownerB],
    );
    await sql`insert into public.backup_runs (finished_at, size_bytes) values (now() - interval '1 day', 99)`.execute(backupDb);
    await sql`insert into public.backup_runs (finished_at, size_bytes) values (now(), 1234)`.execute(backupDb);

    const report = await status();
    expect(report.outbox).toEqual({ pending: 3, oldestPendingAt: NOW.toISOString(), blocked: 1 });
    expect(report.storage).toMatchObject({ fileBytes: 1234, fileCount: 2 });
    expect(report.storage.databaseBytes).toBeGreaterThan(0);
    expect(report.backup.lastSizeBytes).toBe(1234);
    expect(Date.parse(report.backup.lastFinishedAt ?? '')).not.toBeNaN();
  });

  it('cortex_app cannot insert backup runs and cortex_backup cannot write worker status', async () => {
    await writeWorkerHeartbeat(appDb, { startedAt: NOW, now: NOW, embedding: 'ready', modelKey: MODEL_KEY, notifyChannels: [] });

    await expect(
      write((tx) => sql`insert into public.backup_runs (finished_at, size_bytes) values (now(), 1)`.execute(sqlFor(tx))),
    ).rejects.toThrow(/permission denied/);
    await expect(
      sql`insert into public.worker_status (id, started_at, seen_at, embedding_status) values ('worker', now(), now(), 'off')`.execute(backupDb),
    ).rejects.toThrow(/permission denied/);
    await expect(sql`update public.worker_status set seen_at = now()`.execute(backupDb)).rejects.toThrow(/permission denied/);
  });

  it('reindexAll queues every live document and counts only those', async () => {
    const first = await createItem('Satu');
    const second = await createItem('Dua');
    const trashed = await createItem('Dibuang');
    for (const id of [first, second, trashed]) await markEmbedded(id);
    await write((tx) => tree.trash(tx, trashed));
    expect((await status()).search.pending).toBe(0);

    expect(await write((tx) => service.reindexAll(tx))).toEqual({ documents: 2 });
    expect((await status()).search).toMatchObject({ documents: 2, pending: 2, embedded: 0 });
  });
});

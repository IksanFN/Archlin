import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildCaptureTargets, buildRegistry, systemIds } from '@archlin/kernel';
import type { CaptureItem, CaptureTarget, WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createInMemoryStorage, FakeClock, noRelatedSearch } from '@archlin/testing/fakes';
import { utf8 } from '@archlin/testing/files';
import { createMemoryDestination } from '@archlin/testing/logging';
import { createFixtureCaptureTargets, fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSpaceService, createTreeService, TREE_LOCK_CLASS } from '../entities';
import { createEventPublisher } from '../events';
import { BLOB_LOCK_CLASS, createBlobService } from '../files';
import { createLogger } from '../logging';
import type { FileStorage } from '../files';
import { PLATFORM_EVENTS } from '../platform-events';
import { createCaptureService } from './capture-service';
import type { CaptureService, IncomingFile } from './capture-service';

const NOW = new Date('2026-12-04T05:00:00.000Z');
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const clock = new FakeClock(NOW);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let storage: FileStorage;
let space: { id: string; slug: string };
let seen: { item: CaptureItem; blobLocks: number; treeLocks: number }[];
let service: CaptureService;
let logs: ReturnType<typeof createMemoryDestination>;

const scopeA = () => issueOwnerScope(ownerA);
const scopeB = () => issueOwnerScope(ownerB);

const heldLocks = async (tx: WriteTx, lockClass: number): Promise<number> => {
  const { rows } = await sql<{ n: number }>`
    select count(*)::int as n from pg_locks
    where locktype = 'advisory' and classid = ${lockClass}::int::oid and pid = pg_backend_pid()`.execute(sqlFor(tx));
  return rows[0]?.n ?? 0;
};

// Records what the platform hands a target and which locks the transaction holds at that moment.
const observed = (target: CaptureTarget): CaptureTarget => ({
  ...target,
  async commit(item, input, tx) {
    seen.push({ item, blobLocks: await heldLocks(tx, BLOB_LOCK_CLASS), treeLocks: await heldLocks(tx, TREE_LOCK_CLASS) });
    return target.commit(item, input, tx);
  },
});

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'triage-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
});

afterAll(async () => {
  await db.destroy();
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

beforeEach(async () => {
  await asMigrator(async (client) => {
    await client.query('DELETE FROM public.inbox_items');
    await client.query('DELETE FROM public.entities');
    await client.query('DELETE FROM public.spaces');
    await client.query('DELETE FROM public.blobs');
  });
  clock.set(NOW);
  storage = createInMemoryStorage(clock);
  seen = [];
  logs = createMemoryDestination();
  service = createCaptureService({
    uow,
    blobs: createBlobService({ registry, files: storage, clock }),
    targets: buildCaptureTargets(['fixture'], createFixtureCaptureTargets({ tree }).map(observed)),
    registry,
    search: noRelatedSearch,
    settings: { duplicateThresholds: { semantic: 0.92, trigram: 0.8 } },
    clock,
    ids: systemIds,
    logger: createLogger({ level: 'info', service: 'test', destination: logs }),
  });
  space = await uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Operasional', icon: null }));
});

const textFile = async (text: string, filename: string): Promise<IncomingFile> => ({
  filename,
  declaredMime: 'text/plain',
  staged: await storage.stage(
    new ReadableStream({
      start(controller) {
        controller.enqueue(utf8(text));
        controller.close();
      },
    }),
    { maxBytes: 1000 },
  ),
});

const capture = async (text: string, files: IncomingFile[] = []): Promise<string> => {
  const receipt = await service.capture(scopeA(), {
    sourceAdapter: 'share',
    clientCaptureId: crypto.randomUUID(),
    text,
    url: 'https://x.id/a',
    sourceLabel: 'Grup WA Tim Infra',
    files,
  });
  return receipt.inboxItemId;
};

const triage = (inboxItemId: string, input: unknown, targetId = 'fixture.note', scope = scopeA()) =>
  service.triage(scope, { inboxItemId, targetId, input: input as never });
const itemOf = (inboxItemId: string) => uow.read(scopeA(), (tx) => service.item(tx, inboxItemId));
const count = (table: 'entities' | 'fixture_item_texts' | 'inbox_item_files' | 'blobs') =>
  asMigrator(async (client) => Number((await client.query(`SELECT count(*) AS n FROM public.${table}`)).rows[0].n));
const nothingWritten = async (inboxItemId: string, files = 0) => {
  expect((await itemOf(inboxItemId)).status).toBe('new');
  expect(await count('entities')).toBe(0);
  expect(await count('fixture_item_texts')).toBe(0);
  expect(await count('inbox_item_files')).toBe(files);
};

describe('CaptureService.triage', () => {
  it('commits through the target, marks the item triaged and drops its file rows in one transaction', async () => {
    const id = await capture('server down', [await textFile('log', 'a.txt')]);
    await uow.write(scopeA(), (tx) => service.snooze(tx, { inboxItemId: id, preset: 'tomorrow' }));
    clock.advance(60_000);
    const result = await triage(id, { spaceId: space.id, title: 'Server down' });
    expect(await itemOf(id)).toMatchObject({
      status: 'triaged',
      resultEntityId: result.entityId,
      triagedAt: clock.now().toISOString(),
      snoozedUntil: null,
      files: [],
    });
    expect(await count('inbox_item_files')).toBe(0);
    // The bytes stay until the ordinary collection decides nothing refers to them.
    expect(await count('blobs')).toBe(1);
    const body = await asMigrator(async (client) => (await client.query('SELECT body FROM public.fixture_item_texts')).rows[0]?.body);
    expect(body).toBe('server down');
  });

  it('keeps only what a late retry and the source suggestions need once the item is triaged', async () => {
    const input = {
      sourceAdapter: 'share' as const,
      clientCaptureId: crypto.randomUUID(),
      text: '[04/12/26 14.05] Rudi: server down',
      url: 'https://x.id/a',
      sourceLabel: 'Grup WA Tim Infra',
      files: [],
    };
    const { inboxItemId } = await service.capture(scopeA(), input);
    const stored = () =>
      asMigrator(async (client) =>
        (
          await client.query(
            `SELECT raw_text, url, source_label, parsed, client_capture_id, request_hash, result_entity_id
             FROM public.inbox_items WHERE id = $1`,
            [inboxItemId],
          )
        ).rows[0],
      );
    const before = await stored();
    const result = await triage(inboxItemId, { spaceId: space.id, title: 'Server down' });

    expect(await stored()).toEqual({
      raw_text: '',
      url: null,
      source_label: 'Grup WA Tim Infra',
      parsed: { format: 'plain' },
      client_capture_id: input.clientCaptureId,
      request_hash: before.request_hash,
      result_entity_id: result.entityId,
    });
    expect(await service.capture(scopeA(), input)).toEqual({ inboxItemId, created: false });
    expect(await uow.read(scopeA(), (tx) => service.sourceLabels(tx))).toEqual(['Grup WA Tim Infra']);
  });

  it('reports kind, space slug and title of the created entity', async () => {
    const result = await triage(await capture('isi'), { spaceId: space.id, title: '  Judul Rapi ' });
    expect(result).toEqual({ entityId: expect.any(String), kind: 'fixture.item', spaceSlug: space.slug, title: 'Judul Rapi' });
  });

  it('hands the target the stored item with the owner time zone and the files in order, after the blob lock', async () => {
    const files = [await textFile('satu', 'satu.txt'), await textFile('dua', 'dua.txt')];
    const id = await capture('urut', files);
    await triage(id, { spaceId: space.id, title: 'Urut' });
    const [call] = seen;
    expect(call?.item).toEqual({
      id,
      sourceLabel: 'Grup WA Tim Infra',
      rawText: 'urut',
      url: 'https://x.id/a',
      createdAt: NOW,
      timeZone: 'Asia/Jakarta',
      files: [
        { id: expect.any(String), blobSha256: files[0]?.staged.sha256, filename: 'satu.txt', mime: 'text/plain', size: 4 },
        { id: expect.any(String), blobSha256: files[1]?.staged.sha256, filename: 'dua.txt', mime: 'text/plain', size: 3 },
      ],
    });
    // Blob lock first, tree lock later inside the target: the order uploads and duplication keep.
    expect(call).toMatchObject({ blobLocks: 1, treeLocks: 0 });
  });

  it('takes no blob lock for an item without files', async () => {
    await triage(await capture('tanpa file'), { spaceId: space.id, title: 'Teks' });
    expect(seen[0]).toMatchObject({ blobLocks: 0, treeLocks: 0 });
  });

  it('input the target rejects changes nothing', async () => {
    const id = await capture('ditolak', [await textFile('x', 'x.txt')]);
    await expect(triage(id, { spaceId: space.id, title: '' })).rejects.toMatchObject({
      code: 'invalid_capture_input',
      details: { issues: [{ path: 'title' }] },
    });
    await expect(triage(id, { spaceId: space.id, title: 'ok', extra: 1 })).rejects.toMatchObject({
      code: 'invalid_capture_input',
    });
    await expect(triage(id, null)).rejects.toMatchObject({ code: 'invalid_capture_input' });
    expect(seen).toEqual([]);
    await nothingWritten(id, 1);
  });

  it('logs a triage only once it is committed', async () => {
    // A deferred check fails at COMMIT, after every statement of the triage has run.
    await asMigrator((client) =>
      client.query(`
        CREATE FUNCTION public.refuse_marked_text() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.body = 'refused at commit' THEN RAISE EXCEPTION 'refused at commit' USING ERRCODE = '23514'; END IF;
          RETURN NEW;
        END $$;
        CREATE CONSTRAINT TRIGGER refuse_marked_text AFTER INSERT ON public.fixture_item_texts
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.refuse_marked_text();`),
    );
    try {
      const refused = await capture('refused at commit');
      await expect(triage(refused, { spaceId: space.id, title: 'Ditolak' })).rejects.toMatchObject({ code: '23514' });
      expect((await itemOf(refused)).status).toBe('new');
      expect(logs.text()).not.toContain('capture triaged');

      await triage(await capture('diterima'), { spaceId: space.id, title: 'Diterima' });
      expect(logs.text()).toContain('capture triaged');
    } finally {
      await asMigrator((client) =>
        client.query('DROP TRIGGER refuse_marked_text ON public.fixture_item_texts; DROP FUNCTION public.refuse_marked_text()'),
      );
    }
  });

  it('an unknown target id is refused', async () => {
    const id = await capture('target');
    await expect(triage(id, {}, 'fixture.unknown')).rejects.toMatchObject({ code: 'unknown_capture_target' });
    await nothingWritten(id);
  });

  it('a commit that fails after writing rolls the item and the entity back', async () => {
    const id = await capture('gagal', [await textFile('x', 'x.txt')]);
    await expect(triage(id, { spaceId: space.id, title: 'fail-commit' })).rejects.toThrow('fixture commit failure');
    await nothingWritten(id, 1);
  });

  it('two triages of one item in parallel create one page and the second gets inbox_item_triaged', async () => {
    const id = await capture('rebutan');
    const outcomes = await Promise.allSettled([
      triage(id, { spaceId: space.id, title: 'A' }),
      triage(id, { spaceId: space.id, title: 'B' }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const won = outcomes.find((outcome) => outcome.status === 'fulfilled');
    const lost = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(lost?.reason).toMatchObject({
      code: 'inbox_item_triaged',
      kind: 'conflict',
      details: { resultEntityId: won?.value.entityId },
    });
    expect(await count('fixture_item_texts')).toBe(1);
  });

  it('triage racing a discard ends in exactly one of the two states', async () => {
    const id = await capture('balapan');
    const outcomes = await Promise.allSettled([
      triage(id, { spaceId: space.id, title: 'A' }),
      uow.write(scopeA(), (tx) => service.discard(tx, { inboxItemId: id })),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const status = (await itemOf(id)).status;
    expect(await count('fixture_item_texts')).toBe(status === 'triaged' ? 1 : 0);
    const lost = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(lost?.reason).toMatchObject({ code: status === 'triaged' ? 'inbox_item_triaged' : 'inbox_item_discarded' });
  });

  it('triage of a discarded item changes nothing', async () => {
    const id = await capture('dibuang');
    await uow.write(scopeA(), (tx) => service.discard(tx, { inboxItemId: id }));
    await expect(triage(id, { spaceId: space.id, title: 'A' })).rejects.toMatchObject({ code: 'inbox_item_discarded' });
    expect((await itemOf(id)).status).toBe('discarded');
    expect(await count('entities')).toBe(0);
  });

  it('owner B cannot triage owner A item', async () => {
    const id = await capture('milik A');
    await expect(triage(id, { spaceId: space.id, title: 'B' }, 'fixture.note', scopeB())).rejects.toMatchObject({
      code: 'inbox_item_not_found',
    });
    await nothingWritten(id);
  });
});

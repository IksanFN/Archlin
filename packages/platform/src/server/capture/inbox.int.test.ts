import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildCaptureTargets, buildRegistry, systemIds } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createInMemoryStorage, FakeClock, noopLogger, noRelatedSearch } from '@archlin/testing/fakes';
import { utf8 } from '@archlin/testing/files';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blobKey, INBOX_PAGE_SIZE, INBOX_PREVIEW_CHARS } from '../../contracts';
import type { InboxTab, SnoozeInput } from '../../contracts';
import { createBlobService } from '../files';
import type { FileStorage } from '../files';
import { PLATFORM_EVENTS } from '../platform-events';
import { createCaptureService, inboxCountsSql } from './capture-service';
import type { CaptureService, IncomingFile } from './capture-service';
import { createInboxPurgeTask, INBOX_PURGE_INTERVAL_MS, purgeDiscardedItems } from './purge-task';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// A Friday, 12:00 in Jakarta.
const NOW = new Date('2026-12-04T05:00:00.000Z');
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let clock: FakeClock;
let storage: FileStorage;
let blobs: ReturnType<typeof createBlobService>;
let service: CaptureService;

const scopeA = () => issueOwnerScope(ownerA);
const scopeB = () => issueOwnerScope(ownerB);

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'inbox-test', max: 4 });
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
    await client.query('DELETE FROM public.blobs');
    await client.query(`UPDATE public.user_settings SET timezone = 'Asia/Jakarta'`);
  });
  clock = new FakeClock(NOW);
  storage = createInMemoryStorage(clock);
  blobs = createBlobService({ registry, files: storage, clock });
  const targets = buildCaptureTargets([], []);
  service = createCaptureService({
    uow,
    blobs,
    targets,
    registry,
    search: noRelatedSearch,
    settings: { duplicateThresholds: { semantic: 0.92, trigram: 0.8 } },
    clock,
    ids: systemIds,
    logger: noopLogger,
  });
});

const capture = async (
  text: string,
  patch: { sourceLabel?: string; files?: IncomingFile[]; owner?: string } = {},
): Promise<string> => {
  // Distinct instants keep "oldest first" meaningful without depending on id ordering.
  clock.advance(1_000);
  const receipt = await service.capture(issueOwnerScope(patch.owner ?? ownerA), {
    sourceAdapter: 'quick',
    clientCaptureId: crypto.randomUUID(),
    text,
    url: null,
    sourceLabel: patch.sourceLabel ?? null,
    files: patch.files ?? [],
  });
  return receipt.inboxItemId;
};

const textFile = async (text: string): Promise<IncomingFile> => ({
  filename: 'catatan.txt',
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

const list = (tab: InboxTab, offset = 0, scope = scopeA()) => uow.read(scope, (tx) => service.list(tx, { tab, offset, limit: INBOX_PAGE_SIZE }));
const textsIn = async (tab: InboxTab) => (await list(tab)).items.map((item) => item.preview);
const badge = () => uow.read(scopeA(), (tx) => service.badge(tx));
const snooze = (inboxItemId: string, choice: { preset: 'tomorrow' | 'next_monday' } | { date: string }) =>
  uow.write(scopeA(), (tx) => service.snooze(tx, { inboxItemId, ...choice } as SnoozeInput));
const discard = (inboxItemId: string) => uow.write(scopeA(), (tx) => service.discard(tx, { inboxItemId }));
const restore = (inboxItemId: string) => uow.write(scopeA(), (tx) => service.restore(tx, { inboxItemId }));
const markTriaged = (inboxItemId: string) =>
  asMigrator((client) =>
    client.query(`UPDATE public.inbox_items SET status = 'triaged', triaged_at = now(), raw_text = '', url = null, source_label = null, parsed = '{"format":"plain"}', snoozed_until = null WHERE id = $1`, [
      inboxItemId,
    ]),
  );
const statusInDb = (inboxItemId: string) =>
  asMigrator(async (client) => (await client.query('SELECT status FROM public.inbox_items WHERE id = $1', [inboxItemId])).rows[0]?.status);
const countItems = () =>
  asMigrator(async (client) => Number((await client.query('SELECT count(*) AS n FROM public.inbox_items')).rows[0].n));

interface PlanNode {
  'Relation Name'?: string;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  'Rows Removed by Filter'?: number;
  Plans?: PlanNode[];
}

// Rows a plan pulled from a table, whether it kept them or filtered them out afterwards.
const rowsRead = (node: PlanNode, table: string): number =>
  (node['Relation Name'] === table
    ? (node['Actual Rows'] ?? 0) * (node['Actual Loops'] ?? 1) + (node['Rows Removed by Filter'] ?? 0)
    : 0) + (node.Plans ?? []).reduce((total, child) => total + rowsRead(child, table), 0);

describe('Inbox tabs and badge', () => {
  it('counts the tabs without reading triaged items, which are never deleted', async () => {
    await capture('baru');
    for (let i = 0; i < 20; i += 1) await markTriaged(await capture(`selesai ${i}`));
    const read = await uow.read(scopeA(), async (tx) => {
      // Without it a twenty-row table is always scanned whole, whatever indexes exist.
      await sql`set local enable_seqscan = off`.execute(sqlFor(tx));
      const { rows } = await sql<{ 'QUERY PLAN': { Plan: PlanNode }[] }>`
        explain (analyze, format json) ${inboxCountsSql(clock.now())}`.execute(sqlFor(tx));
      const [explained] = rows[0]?.['QUERY PLAN'] ?? [];
      return explained === undefined ? Number.NaN : rowsRead(explained.Plan, 'inbox_items');
    });
    expect(read).toBe(1);
  });

  it('the Baru tab lists new and due snoozed items oldest first; Ditunda lists future snoozes; Dibuang newest discard first', async () => {
    const first = await capture('pertama');
    const soon = await capture('tunda besok');
    const later = await capture('tunda lama');
    const oldBin = await capture('buang dulu');
    const newBin = await capture('buang kemudian');
    await capture('terakhir');
    const done = await capture('sudah rapi');
    await snooze(later, { date: '2026-12-20' });
    await snooze(soon, { preset: 'tomorrow' });
    await snooze(first, { preset: 'tomorrow' });
    await discard(oldBin);
    clock.advance(HOUR);
    await discard(newBin);
    await markTriaged(done);

    expect(await textsIn('new')).toEqual(['terakhir']);
    expect(await textsIn('snoozed')).toEqual(['pertama', 'tunda besok', 'tunda lama']);
    expect(await textsIn('discarded')).toEqual(['buang kemudian', 'buang dulu']);
    expect((await list('new')).counts).toEqual({ new: 1, snoozed: 3, discarded: 2 });

    clock.advance(DAY);
    expect(await textsIn('new')).toEqual(['pertama', 'tunda besok', 'terakhir']);
    expect(await textsIn('snoozed')).toEqual(['tunda lama']);
    expect((await list('discarded')).counts).toEqual({ new: 3, snoozed: 1, discarded: 2 });
  });

  it('a snooze that falls due moves to Baru without a write', async () => {
    const id = await capture('besok');
    await snooze(id, { preset: 'tomorrow' });
    expect(await textsIn('new')).toEqual([]);
    clock.advance(DAY);
    expect(await textsIn('new')).toEqual(['besok']);
    expect(await statusInDb(id)).toBe('snoozed');
  });

  it('the badge counts Baru and flags aging after seven days', async () => {
    await capture('lama');
    const parked = await capture('ditunda');
    await discard(await capture('dibuang'));
    await snooze(parked, { date: '2027-01-01' });
    clock.advance(6 * DAY);
    expect(await badge()).toEqual({ count: 1, aging: false });
    clock.advance(DAY + 60_000);
    expect(await badge()).toEqual({ count: 1, aging: true });
  });

  it('an empty inbox has a zero badge and empty tabs', async () => {
    expect(await badge()).toEqual({ count: 0, aging: false });
    expect(await list('new')).toEqual({ tab: 'new', items: [], counts: { new: 0, snoozed: 0, discarded: 0 }, hasMore: false });
  });

  it('pages hold fifty items and report hasMore', async () => {
    for (let i = 0; i < 51; i += 1) await capture(`item ${i}`);
    const firstPage = await list('new');
    expect([firstPage.items.length, firstPage.hasMore, firstPage.counts.new]).toEqual([50, true, 51]);
    const secondPage = await list('new', 50);
    expect([secondPage.items.map((item) => item.preview), secondPage.hasMore]).toEqual([['item 50'], false]);
  });

  it('a larger limit returns every shown item in one page, so a reload is one call', async () => {
    for (let i = 0; i < 120; i += 1) await capture(`item ${i}`);
    const shown = await uow.read(scopeA(), (tx) => service.list(tx, { tab: 'new', offset: 0, limit: 100 }));
    expect([shown.items.length, shown.hasMore, shown.counts.new]).toEqual([100, true, 120]);
    const all = await uow.read(scopeA(), (tx) => service.list(tx, { tab: 'new', offset: 0, limit: 120 }));
    expect([all.items.length, all.hasMore]).toEqual([120, false]);
  });

  it('lists a preview of a long capture and leaves the whole text to the item', async () => {
    const id = await capture(`${'a'.repeat(INBOX_PREVIEW_CHARS)}${'b'.repeat(5_000)}`);
    const [listed] = (await list('new')).items;
    expect(listed).toMatchObject({ id, preview: 'a'.repeat(INBOX_PREVIEW_CHARS), truncated: true });
    expect(listed).not.toHaveProperty('rawText');
    expect(listed).not.toHaveProperty('parsed');
    expect((await uow.read(scopeA(), (tx) => service.item(tx, id))).rawText).toHaveLength(INBOX_PREVIEW_CHARS + 5_000);
  });

  it('previews a copied chat by what was said, without the date and sender of each line', async () => {
    await capture('[04/12/26 14.05] Rudi: server down\n[04/12/26 14.06] Sinta: cek VPN dulu');
    await capture('Catatan biasa: [bukan chat]');
    expect(await textsIn('new')).toEqual(['server down\ncek VPN dulu', 'Catatan biasa: [bukan chat]']);
  });

  it('each listed item carries its own files in order', async () => {
    await capture('dua file', { files: [await textFile('a'), await textFile('b')] });
    await capture('satu file', { files: [await textFile('c')] });
    await capture('tanpa file');
    expect((await list('new')).items.map((item) => item.files.map((file) => file.size))).toEqual([[1, 1], [1], []]);
  });

  it('owner B sees none of owner A items', async () => {
    await capture('milik A', { sourceLabel: 'Grup A' });
    expect((await list('new', 0, scopeB())).counts).toEqual({ new: 0, snoozed: 0, discarded: 0 });
    expect(await uow.read(scopeB(), (tx) => service.badge(tx))).toEqual({ count: 0, aging: false });
    expect(await uow.read(scopeB(), (tx) => service.sourceLabels(tx))).toEqual([]);
  });

  it('sourceLabels lists the ten most recently used distinct labels', async () => {
    for (let i = 1; i <= 12; i += 1) await capture(`pesan ${i}`, { sourceLabel: `Grup ${i}` });
    await capture('lagi', { sourceLabel: 'Grup 1' });
    await capture('tanpa label');
    expect(await uow.read(scopeA(), (tx) => service.sourceLabels(tx))).toEqual(
      ['1', '12', '11', '10', '9', '8', '7', '6', '5', '4'].map((n) => `Grup ${n}`),
    );
  });
});

describe('snooze, discard and restore', () => {
  it('snooze tomorrow lands at 08:00 in the owner time zone', async () => {
    const id = await capture('zona');
    clock.set(new Date('2026-12-04T15:00:00.000Z'));
    expect((await snooze(id, { preset: 'tomorrow' })).snoozedUntil).toBe('2026-12-05T01:00:00.000Z');
    await asMigrator((client) => client.query(`UPDATE public.user_settings SET timezone = 'America/New_York'`));
    expect((await snooze(id, { preset: 'tomorrow' })).snoozedUntil).toBe('2026-12-05T13:00:00.000Z');
  });

  it('uses the local day, not the UTC day, to pick tomorrow and the next Monday', async () => {
    const id = await capture('lewat tengah malam');
    // 00:30 on Saturday in Jakarta, still Friday in UTC.
    clock.set(new Date('2026-12-04T17:30:00.000Z'));
    expect((await snooze(id, { preset: 'tomorrow' })).snoozedUntil).toBe('2026-12-06T01:00:00.000Z');
    expect((await snooze(id, { preset: 'next_monday' })).snoozedUntil).toBe('2026-12-07T01:00:00.000Z');
    expect((await snooze(id, { date: '2026-12-10' })).snoozedUntil).toBe('2026-12-10T01:00:00.000Z');
  });

  it('a picked date that is not after today is refused with snooze_in_past', async () => {
    const id = await capture('hari ini');
    await expect(snooze(id, { date: '2026-12-04' })).rejects.toMatchObject({ code: 'snooze_in_past' });
    await expect(snooze(id, { date: '2026-12-01' })).rejects.toMatchObject({ code: 'snooze_in_past' });
    expect(await statusInDb(id)).toBe('new');
  });

  it('snooze, discard and restore refuse a triaged item; discard and restore repeat safely', async () => {
    const done = await capture('rapi');
    await markTriaged(done);
    await expect(snooze(done, { preset: 'tomorrow' })).rejects.toMatchObject({ code: 'inbox_item_triaged' });
    await expect(discard(done)).rejects.toMatchObject({ code: 'inbox_item_triaged' });
    await expect(restore(done)).rejects.toMatchObject({ code: 'inbox_item_not_discarded' });

    const id = await capture('ulang');
    expect((await restore(id)).status).toBe('new');
    const discarded = await discard(id);
    clock.advance(HOUR);
    expect(await discard(id)).toEqual(discarded);
    await expect(snooze(id, { preset: 'tomorrow' })).rejects.toMatchObject({ code: 'inbox_item_discarded' });
    expect((await restore(id)).status).toBe('new');
    await snooze(id, { preset: 'tomorrow' });
    await expect(restore(id)).rejects.toMatchObject({ code: 'inbox_item_not_discarded' });
  });

  it('discarding a snoozed item clears the snooze and restore brings it back to Baru', async () => {
    const id = await capture('pulih');
    await snooze(id, { date: '2026-12-20' });
    expect(await discard(id)).toMatchObject({ status: 'discarded', snoozedUntil: null, discardedAt: clock.now().toISOString() });
    expect(await restore(id)).toMatchObject({ status: 'new', snoozedUntil: null, discardedAt: null });
    expect(await textsIn('new')).toEqual(['pulih']);
  });

  it('owner B cannot snooze, discard or restore owner A items', async () => {
    const id = await capture('dijaga');
    const asB = (work: 'discard' | 'restore') => uow.write(scopeB(), (tx) => service[work](tx, { inboxItemId: id }));
    await expect(asB('discard')).rejects.toMatchObject({ code: 'inbox_item_not_found' });
    await expect(asB('restore')).rejects.toMatchObject({ code: 'inbox_item_not_found' });
    await expect(
      uow.write(scopeB(), (tx) => service.snooze(tx, { inboxItemId: id, preset: 'tomorrow' })),
    ).rejects.toMatchObject({ code: 'inbox_item_not_found' });
    expect(await statusInDb(id)).toBe('new');
  });
});

describe('purge of discarded items', () => {
  const purge = () => uow.write(scopeA(), (tx) => purgeDiscardedItems(tx, clock.now()));

  it('purge deletes items discarded more than thirty days ago and keeps new, snoozed and newer discards', async () => {
    await capture('baru');
    const parked = await capture('tunda');
    await snooze(parked, { date: '2027-06-01' });
    await discard(await capture('lama dibuang'));
    clock.advance(2 * DAY);
    await discard(await capture('baru dibuang'));
    clock.advance(28 * DAY + HOUR);
    expect(await purge()).toBe(1);
    expect(await textsIn('discarded')).toEqual(['baru dibuang']);
    expect(await countItems()).toBe(3);
    clock.advance(400 * DAY);
    expect(await purge()).toBe(1);
    expect(await countItems()).toBe(2);
  });

  it('the files of a purged item stop counting as blob references', async () => {
    const file = await textFile('lampiran');
    const id = await capture('berfile', { files: [file] });
    await discard(id);
    clock.advance(25 * HOUR);
    expect(await uow.write(scopeA(), (tx) => blobs.collectGarbage(tx))).toMatchObject({ marked: 0 });
    clock.advance(30 * DAY);
    expect(await purge()).toBe(1);
    expect(await uow.write(scopeA(), (tx) => blobs.collectGarbage(tx))).toMatchObject({ marked: 1, deleted: 0 });
    clock.advance(25 * HOUR);
    expect(await uow.write(scopeA(), (tx) => blobs.collectGarbage(tx))).toMatchObject({ deleted: 1 });
    expect(await storage.exists(blobKey(ownerA, file.staged.sha256))).toBe(false);
  });

  it('the periodic task purges only the owner it runs for', async () => {
    const task = createInboxPurgeTask({ uow, clock, logger: noopLogger });
    expect([task.id, task.intervalMs]).toEqual(['platform.inboxPurge', INBOX_PURGE_INTERVAL_MS]);
    await discard(await capture('milik A'));
    const theirs = await capture('milik B', { owner: ownerB });
    await uow.write(scopeB(), (tx) => service.discard(tx, { inboxItemId: theirs }));
    clock.advance(31 * DAY);
    await task.run(scopeA(), new AbortController().signal);
    expect(await countItems()).toBe(1);
    expect(await statusInDb(theirs)).toBe('discarded');
  });
});

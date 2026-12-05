import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildCaptureTargets, buildRegistry, systemIds } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { SENTINEL } from '@archlin/testing/auth';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createInMemoryStorage, FakeClock, noRelatedSearch } from '@archlin/testing/fakes';
import { PNG_BYTES, pdfFixture, utf8 } from '@archlin/testing/files';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { createMemoryDestination } from '@archlin/testing/logging';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CAPTURE_BODY_MAX_BYTES } from '../../contracts';
import { createBlobService } from '../files';
import type { FileStorage } from '../files';
import { createLogger } from '../logging';
import { PLATFORM_EVENTS } from '../platform-events';
import { createCaptureService } from './capture-service';
import type { CaptureInput, CaptureService, IncomingFile } from './capture-service';

const NOW = new Date('2026-12-04T05:00:00.000Z');
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let clock: FakeClock;
let storage: FileStorage;
let logs: ReturnType<typeof createMemoryDestination>;
let service: CaptureService;

const scopeA = () => issueOwnerScope(ownerA);
const scopeB = () => issueOwnerScope(ownerB);

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'capture-service-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
});

afterAll(async () => {
  await db.destroy();
});

const withMigrator = async <T>(work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

beforeEach(async () => {
  await withMigrator(async (client) => {
    await client.query('DELETE FROM public.inbox_items');
    await client.query('DELETE FROM public.blobs');
  });
  clock = new FakeClock(NOW);
  storage = createInMemoryStorage(clock);
  logs = createMemoryDestination();
  service = createCaptureService({
    uow,
    blobs: createBlobService({ registry, files: storage, clock }),
    targets: buildCaptureTargets([], []),
    registry,
    search: noRelatedSearch,
    settings: { duplicateThresholds: { semantic: 0.92, trigram: 0.8 } },
    clock,
    ids: systemIds,
    logger: createLogger({ level: 'debug', service: 'test', destination: logs }),
  });
});

const count = (table: 'inbox_items' | 'blobs', owner: string) =>
  withMigrator(async (client) =>
    Number((await client.query(`SELECT count(*) AS n FROM public.${table} WHERE owner_id = $1`, [owner])).rows[0].n),
  );

const input = (sourceAdapter: 'quick' | 'share', patch: Partial<CaptureInput> = {}): CaptureInput => ({
  sourceAdapter,
  clientCaptureId: crypto.randomUUID(),
  text: '',
  url: null,
  sourceLabel: null,
  files: [],
  ...patch,
});
const quick = (patch: Partial<CaptureInput> = {}) => input('quick', patch);
const share = (patch: Partial<CaptureInput> = {}) => input('share', patch);

const stage = async (content: Uint8Array | string, declaredMime: string | null, filename = 'catatan.txt'): Promise<IncomingFile> => {
  const bytes = typeof content === 'string' ? utf8(content) : content;
  const staged = await storage.stage(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    { maxBytes: CAPTURE_BODY_MAX_BYTES },
  );
  return { filename, declaredMime, staged };
};

const itemOf = (inboxItemId: string, scope = scopeA()) => uow.read(scope, (tx) => service.item(tx, inboxItemId));

describe('CaptureService.capture', () => {
  it('stores a quick capture with the parsed source and returns created', async () => {
    const receipt = await service.capture(
      scopeA(),
      quick({ text: '[04/12/26 14.05] Rudi: server down', sourceLabel: '  Grup WA Tim Infra  ' }),
    );
    expect(receipt.created).toBe(true);
    expect(await itemOf(receipt.inboxItemId)).toEqual({
      id: receipt.inboxItemId,
      sourceAdapter: 'quick',
      sourceLabel: 'Grup WA Tim Infra',
      rawText: '[04/12/26 14.05] Rudi: server down',
      url: null,
      parsed: { format: 'whatsapp', messages: [{ sender: 'Rudi', sentAt: '2026-12-04T14:05', text: 'server down' }] },
      status: 'new',
      snoozedUntil: null,
      createdAt: NOW.toISOString(),
      discardedAt: null,
      triagedAt: null,
      resultEntityId: null,
      files: [],
    });
  });

  it('a retry with the same clientCaptureId after a lost response returns the first item', async () => {
    const once = quick({ text: 'satu kali' });
    const first = await service.capture(scopeA(), once);
    const again = await service.capture(scopeA(), once);
    expect(again).toEqual({ inboxItemId: first.inboxItemId, created: false });
    expect(await count('inbox_items', ownerA)).toBe(1);
  });

  it('a retry that renames the source label still returns the first item and keeps its label', async () => {
    const once = quick({ text: 'sama', sourceLabel: 'Grup A' });
    const first = await service.capture(scopeA(), once);
    expect(await service.capture(scopeA(), { ...once, sourceLabel: 'Grup B' })).toEqual({
      inboxItemId: first.inboxItemId,
      created: false,
    });
    expect((await itemOf(first.inboxItemId)).sourceLabel).toBe('Grup A');
  });

  it('a retry that carries a label the sender chose applies it, and leaves a triaged item as it is', async () => {
    const once = quick({ text: 'dipilih', sourceLabel: 'Grup A' });
    const first = await service.capture(scopeA(), once);
    const resend = (sourceLabel: string) => service.capture(scopeA(), { ...once, sourceLabel, relabelOnResend: true });

    expect(await resend('  Grup B  ')).toEqual({ inboxItemId: first.inboxItemId, created: false });
    expect((await itemOf(first.inboxItemId)).sourceLabel).toBe('Grup B');

    await withMigrator((client) =>
      client.query(
        `UPDATE public.inbox_items SET status = 'triaged', triaged_at = now(), raw_text = '', url = null, source_label = null, parsed = '{"format":"plain"}' WHERE id = $1`,
        [first.inboxItemId],
      ),
    );
    expect(await resend('Telat')).toEqual({ inboxItemId: first.inboxItemId, created: false });
    expect((await itemOf(first.inboxItemId)).sourceLabel).toBeNull();
  });

  it('the same key with a different payload is refused with capture_conflict and writes nothing', async () => {
    const once = quick({ text: 'asli' });
    await service.capture(scopeA(), once);
    await expect(service.capture(scopeA(), { ...once, text: 'diubah' })).rejects.toMatchObject({
      code: 'capture_conflict',
      kind: 'conflict',
    });
    await expect(
      service.capture(scopeA(), { ...once, files: [await stage('halo', 'text/plain')] }),
    ).rejects.toMatchObject({ code: 'capture_conflict' });
    expect(await count('inbox_items', ownerA)).toBe(1);
    expect(await count('blobs', ownerA)).toBe(0);
  });

  it('keys are scoped to the owner', async () => {
    const once = quick({ text: 'dua pemilik' });
    const mine = await service.capture(scopeA(), once);
    const theirs = await service.capture(scopeB(), once);
    expect(theirs.created).toBe(true);
    expect(theirs.inboxItemId).not.toBe(mine.inboxItemId);
  });

  it('parallel captures with one key store one item', async () => {
    const once = quick({ text: 'paralel' });
    const results = await Promise.all([service.capture(scopeA(), once), service.capture(scopeA(), once)]);
    expect(new Set(results.map((result) => result.inboxItemId)).size).toBe(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(await count('inbox_items', ownerA)).toBe(1);
  });

  it('stores files as blobs referenced by the item, in order, with the sniffed type', async () => {
    const png = await stage(PNG_BYTES, 'application/octet-stream', 'C:\\foto\\layar.png');
    const pdf = await stage(pdfFixture('isi'), 'text/plain', 'laporan.pdf');
    const { inboxItemId } = await service.capture(scopeA(), share({ files: [png, pdf] }));
    const view = await itemOf(inboxItemId);
    expect(view.files.map(({ filename, mime, size }) => ({ filename, mime, size }))).toEqual([
      { filename: 'layar.png', mime: 'image/png', size: png.staged.size },
      { filename: 'laporan.pdf', mime: 'application/pdf', size: pdf.staged.size },
    ]);
    const second = view.files[1];
    expect(second).toBeDefined();
    const record = await uow.read(scopeA(), (tx) => service.file(tx, second?.id ?? ''));
    expect(record).toEqual({ ...second, blobSha256: pdf.staged.sha256 });
    expect(await count('blobs', ownerA)).toBe(2);
  });

  it('accepts a capture that is only a url or only a file', async () => {
    await expect(service.capture(scopeA(), quick({ url: 'https://x.id/a' }))).resolves.toMatchObject({ created: true });
    await expect(
      service.capture(scopeA(), share({ files: [await stage('halo', 'text/plain')] })),
    ).resolves.toMatchObject({ created: true });
  });

  it('rejects empty, oversized and unsupported captures before writing', async () => {
    await expect(service.capture(scopeA(), quick({ text: '  \n ' }))).rejects.toMatchObject({ code: 'capture_empty' });
    await expect(service.capture(scopeA(), quick({ text: 'x'.repeat(100_001) }))).rejects.toMatchObject({
      code: 'capture_text_too_long',
    });
    await expect(service.capture(scopeA(), quick({ text: 'x', url: 'javascript:alert(1)' }))).rejects.toMatchObject({
      code: 'invalid_url',
    });
    await expect(service.capture(scopeA(), quick({ text: 'x', sourceLabel: 'x'.repeat(121) }))).rejects.toMatchObject({
      code: 'source_label_too_long',
    });
    const six = await Promise.all(Array.from({ length: 6 }, (_, i) => stage(`isi ${i}`, 'text/plain')));
    await expect(service.capture(scopeA(), share({ files: six }))).rejects.toMatchObject({ code: 'too_many_files' });
    await expect(
      service.capture(scopeA(), share({ files: [await stage('<svg/>', 'image/svg+xml', 'a.svg')] })),
    ).rejects.toMatchObject({ code: 'unsupported_file_type', kind: 'unsupported_media_type' });
    await expect(
      service.capture(scopeA(), share({ files: [await stage('# judul', 'text/markdown', 'a.md')] })),
    ).rejects.toMatchObject({ code: 'unsupported_file_type' });
    await expect(service.capture(scopeA(), share({ files: [await stage('', 'text/plain')] }))).rejects.toMatchObject({
      code: 'file_empty',
    });
    expect(await count('inbox_items', ownerA)).toBe(0);
    expect(await count('blobs', ownerA)).toBe(0);
  });

  it('a label of only invisible marks is no label, and a capture of only them is empty', async () => {
    const { inboxItemId } = await service.capture(scopeA(), quick({ text: 'isi', sourceLabel: '‎‏' }));
    expect((await uow.read(scopeA(), (tx) => service.item(tx, inboxItemId))).sourceLabel).toBeNull();
    await expect(service.capture(scopeA(), quick({ text: '‎​\n' }))).rejects.toMatchObject({ code: 'capture_empty' });
  });

  it('counts the text limit in code points', async () => {
    await expect(service.capture(scopeA(), quick({ text: '😀'.repeat(100_000) }))).resolves.toMatchObject({
      created: true,
    });
  });

  it('removes a NUL character instead of failing', async () => {
    const { inboxItemId } = await service.capture(
      scopeA(),
      quick({ text: 'a\u0000b', url: 'https://x.id/\u0000a', sourceLabel: 'S\u0000' }),
    );
    expect(await itemOf(inboxItemId)).toMatchObject({ rawText: 'ab', url: 'https://x.id/a', sourceLabel: 'S' });
  });

  it('replaces an unpaired surrogate instead of failing on the parsed message', async () => {
    const { inboxItemId } = await service.capture(scopeA(), quick({ text: '[04/12/26 14.05] Rudi: rusak \ud800 😀' }));
    expect(await itemOf(inboxItemId)).toMatchObject({
      rawText: '[04/12/26 14.05] Rudi: rusak \ufffd 😀',
      parsed: { format: 'whatsapp', messages: [{ text: 'rusak \ufffd 😀' }] },
    });
  });

  it('capture never logs the text, label, url or filename', async () => {
    const once = share({
      text: SENTINEL,
      sourceLabel: SENTINEL,
      url: `https://x.id/${SENTINEL}`,
      files: [await stage('halo', 'text/plain', `${SENTINEL}.txt`)],
    });
    await service.capture(scopeA(), once);
    await service.capture(scopeA(), once);
    expect(logs.lines()).toHaveLength(2);
    expect(logs.text()).toContain('capture stored');
    expect(logs.text()).not.toContain(SENTINEL);
  });
});

describe('CaptureService item access', () => {
  it('owner B cannot read or relabel owner A items or files', async () => {
    const { inboxItemId } = await service.capture(
      scopeA(),
      share({ files: [await stage('halo', 'text/plain')] }),
    );
    const fileId = (await itemOf(inboxItemId)).files[0]?.id ?? '';
    await expect(itemOf(inboxItemId, scopeB())).rejects.toMatchObject({ code: 'inbox_item_not_found' });
    await expect(
      uow.write(scopeB(), (tx) => service.updateSource(tx, { inboxItemId, sourceLabel: 'B' })),
    ).rejects.toMatchObject({ code: 'inbox_item_not_found' });
    await expect(uow.read(scopeB(), (tx) => service.file(tx, fileId))).rejects.toMatchObject({
      code: 'inbox_file_not_found',
    });
    expect((await itemOf(inboxItemId)).sourceLabel).toBeNull();
  });

  it('updateSource sets, trims and clears the label and refuses a triaged item', async () => {
    const { inboxItemId } = await service.capture(scopeA(), quick({ text: 'label' }));
    const relabel = (sourceLabel: string | null) =>
      uow.write(scopeA(), (tx) => service.updateSource(tx, { inboxItemId, sourceLabel }));
    expect((await relabel('  Grup Ops  ')).sourceLabel).toBe('Grup Ops');
    expect((await relabel('   ')).sourceLabel).toBeNull();
    expect((await relabel('Grup Ops')).sourceLabel).toBe('Grup Ops');
    expect((await relabel(null)).sourceLabel).toBeNull();
    await withMigrator((client) =>
      client.query(`UPDATE public.inbox_items SET status = 'triaged', triaged_at = now(), raw_text = '', url = null, source_label = null, parsed = '{"format":"plain"}' WHERE id = $1`, [inboxItemId]),
    );
    await expect(relabel('Telat')).rejects.toMatchObject({ code: 'inbox_item_triaged' });
  });

  it('reads a stored parse it cannot validate as plain text and warns with the item id only', async () => {
    const { inboxItemId } = await service.capture(scopeA(), quick({ text: SENTINEL }));
    await withMigrator((client) =>
      client.query(`UPDATE public.inbox_items SET parsed = '{"format":"lain"}' WHERE id = $1`, [inboxItemId]),
    );
    logs.clear();
    expect((await itemOf(inboxItemId)).parsed).toEqual({ format: 'plain' });
    expect(logs.text()).toContain(inboxItemId);
    expect(logs.text()).not.toContain(SENTINEL);
  });
});

import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildCaptureTargets, buildRegistry, systemIds } from '@archlin/kernel';
import type { CaptureItem, OwnerScope, ReadTx, WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import {
  createBlobService,
  createCaptureService,
  createEventPublisher,
  createLinkService,
  createReviewScheduleService,
  createSearchIndexer,
  createSpaceService,
  createTagService,
  createTreeService,
  lockOwnerTree,
  PLATFORM_EVENTS,
  platformHandlers,
  TREE_LOCK_CLASS,
} from '@archlin/platform/server';
import type { CaptureService, IncomingFile } from '@archlin/platform/server';
import { captureTargetContract } from '@archlin/testing/contracts';
import type { CaptureTargetHarness } from '@archlin/testing/contracts';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createInMemoryStorage, FakeClock, noopLogger, noRelatedSearch } from '@archlin/testing/fakes';
import { PNG_BYTES, pdfFixture, utf8 } from '@archlin/testing/files';
import { fixtureMigrations } from '@archlin/testing/fixture-module';
import type { JSONContent } from '@tiptap/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { knowledgeMigrations } from '../migrations';
import { KB_APPEND_TARGET, KB_NEW_PAGE_TARGET, PAGE_SAVE_MAX_BYTES } from '../shared';
import { createKnowledgeApi } from './api';
import { createKnowledgeCaptureTargets } from './capture-targets';
import { createKnowledgeModule } from './module';
import type { KnowledgeDatabase } from './schema';
import { seedSystemNoteTypes } from './seed';

const NOW = new Date('2026-12-04T05:00:00.000Z');
const EMPTY_CONTEXT = { summary: null, whenToUse: null, source: null, aliases: [] as string[] };

const clock = new FakeClock(NOW);
const registry = buildRegistry([createKnowledgeModule({ ids: systemIds })], PLATFORM_EVENTS, platformHandlers({ clock }));
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const search = createSearchIndexer({ registry, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const tags = createTagService({ tree, ids: systemIds, clock });
const links = createLinkService({ registry, ids: systemIds, clock });
const schedules = createReviewScheduleService({ clock, ids: systemIds });
const storage = createInMemoryStorage(clock);
const blobs = createBlobService({ registry, files: storage, clock });
const deps = { tree, tags, links, blobs, search, publisher, schedules, clock, ids: systemIds };
const api = createKnowledgeApi(deps);
const targets = createKnowledgeCaptureTargets(deps);

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let capture: CaptureService;

const scopeA = () => issueOwnerScope(ownerA);
const scopeB = () => issueOwnerScope(ownerB);
const write = <T>(work: (tx: WriteTx) => Promise<T>, scope = scopeA()) => uow.write(scope, work);
const read = <T>(work: (tx: ReadTx) => Promise<T>) => uow.read(scopeA(), work);

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations, knowledgeMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'capture-targets-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
  for (const owner of [ownerA, ownerB]) {
    await uow.write(issueOwnerScope(owner), (tx) => seedSystemNoteTypes(sqlFor<KnowledgeDatabase>(tx), owner, systemIds, NOW));
  }
  capture = createCaptureService({
    uow,
    blobs,
    targets: buildCaptureTargets(registry.moduleIds, targets),
    registry,
    search: noRelatedSearch,
    settings: { duplicateThresholds: { semantic: 0.92, trigram: 0.8 } },
    clock,
    ids: systemIds,
    logger: noopLogger,
  });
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

const numberOf = (query: string) => asMigrator(async (client) => Number((await client.query(query)).rows[0].n));

const noteTypeId = (key: string, scope = scopeA()) =>
  uow.read(scope, async (tx) => {
    const row = await sqlFor<KnowledgeDatabase>(tx)
      .selectFrom('kb_note_types')
      .select('id')
      .where('key', '=', key)
      .executeTakeFirstOrThrow();
    return row.id;
  });

const makeSpace = (scope = scopeA()) => write((tx) => spaces.create(tx, { name: 'Basis', icon: null }), scope);

const makePage = async (spaceId: string, title = 'Target') => {
  const noteType = await noteTypeId('quick_note');
  const { entityId } = await write((tx) =>
    api.pages.createPage(tx, { spaceId, parentId: null, noteTypeId: noteType, placement: 'last', title }),
  );
  return entityId;
};

const getPage = (entityId: string) => read((tx) => api.pages.getPage(tx, entityId));

const save = (entityId: string, baseVersion: number, content: JSONContent) =>
  write((tx) =>
    api.pages.savePage(tx, {
      entityId,
      baseVersion,
      title: 'Target',
      content: content as never,
      context: EMPTY_CONTEXT,
      properties: {},
    }),
  );

const textDocument = (text: string): JSONContent => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const stage = async (bytes: Uint8Array, declaredMime: string, filename: string): Promise<IncomingFile> => ({
  filename,
  declaredMime,
  staged: await storage.stage(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    { maxBytes: 1_000_000 },
  ),
});

const png = () => stage(PNG_BYTES, 'image/png', 'layar.png');
const pdf = () => stage(pdfFixture('isi laporan'), 'application/pdf', 'laporan.pdf');

const captureItem = async (
  patch: { text?: string; url?: string | null; sourceLabel?: string | null; files?: IncomingFile[] } = {},
  scope: OwnerScope = scopeA(),
): Promise<string> => {
  const receipt = await capture.capture(scope, {
    sourceAdapter: 'share',
    clientCaptureId: crypto.randomUUID(),
    text: patch.text ?? 'server down',
    url: patch.url ?? null,
    sourceLabel: patch.sourceLabel === undefined ? 'Grup WA Tim Infra' : patch.sourceLabel,
    files: patch.files ?? [],
  });
  return receipt.inboxItemId;
};

const triage = (inboxItemId: string, targetId: string, input: unknown, scope = scopeA()) =>
  capture.triage(scope, { inboxItemId, targetId, input: input as never });
const newPage = async (inboxItemId: string, spaceId: string, patch: { title?: string; parentId?: string | null } = {}) =>
  triage(inboxItemId, KB_NEW_PAGE_TARGET, {
    spaceId,
    parentId: patch.parentId ?? null,
    noteTypeId: await noteTypeId('runbook'),
    title: patch.title ?? 'Server down',
  });
const append = (inboxItemId: string, entityId: string) => triage(inboxItemId, KB_APPEND_TARGET, { entityId });
const itemOf = (inboxItemId: string) => read((tx) => capture.item(tx, inboxItemId));

const registerOrphan = async (pageId: string): Promise<string> => {
  const staged = (await png()).staged;
  const { attachment } = await write((tx) =>
    api.attachments.register(tx, { pageId, uploadId: systemIds.uuidv7(), filename: 'yatim.png', declaredMime: 'image/png', staged }),
  );
  return attachment.id;
};

const waitForLockWait = () =>
  expect
    .poll(
      () =>
        numberOf(`SELECT count(*) AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid)
                  WHERE NOT l.granted AND a.datname = current_database()`),
      { timeout: 5_000 },
    )
    .toBeGreaterThan(0);

const treeLockIsFree = (): Promise<boolean> =>
  asMigrator(async (client) => {
    await client.query('BEGIN');
    try {
      const { rows } = await client.query('SELECT pg_try_advisory_xact_lock($1, hashtext($2::text)) AS free', [
        TREE_LOCK_CLASS,
        ownerA,
      ]);
      return rows[0].free === true;
    } finally {
      await client.query('ROLLBACK');
    }
  });

const pageRowIsFree = (pageId: string): Promise<boolean> =>
  asMigrator(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query('SELECT 1 FROM public.kb_pages WHERE entity_id = $1 FOR UPDATE NOWAIT', [pageId]);
      return true;
    } catch (err) {
      if ((err as { code?: string }).code === '55P03') return false;
      throw err;
    } finally {
      await client.query('ROLLBACK');
    }
  });

const contractItem = async (): Promise<CaptureItem> => {
  const inboxItemId = await captureItem({ files: [await stage(utf8('log'), 'text/plain', 'log.txt')] });
  const view = await itemOf(inboxItemId);
  const files = await read((tx) => Promise.all(view.files.map((file) => capture.file(tx, file.id))));
  return {
    id: view.id,
    sourceLabel: view.sourceLabel,
    rawText: view.rawText,
    url: view.url,
    createdAt: new Date(view.createdAt),
    timeZone: 'Asia/Jakarta',
    files,
  };
};

const contractHarness = async (
  targetId: string,
  inputs: (spaceId: string) => Promise<{ valid: unknown; invalid: unknown }>,
  writesQuery: string,
): Promise<CaptureTargetHarness> => {
  const target = targets.find((candidate) => candidate.id === targetId);
  if (target === undefined) throw new Error(`missing target ${targetId}`);
  const { valid, invalid } = await inputs((await makeSpace()).id);
  return {
    uow,
    scope: scopeA(),
    target,
    item: contractItem,
    validInput: async () => valid,
    invalidInput: invalid,
    writes: () => numberOf(writesQuery),
  };
};

captureTargetContract(KB_NEW_PAGE_TARGET, () =>
  contractHarness(
    KB_NEW_PAGE_TARGET,
    async (spaceId) => {
      const valid = { spaceId, parentId: null, noteTypeId: await noteTypeId('runbook'), title: 'Kontrak' };
      return { valid, invalid: { ...valid, title: '  ' } };
    },
    'SELECT count(*) AS n FROM public.kb_pages',
  ),
);

captureTargetContract(KB_APPEND_TARGET, () =>
  contractHarness(
    KB_APPEND_TARGET,
    async (spaceId) => ({ valid: { entityId: await makePage(spaceId) }, invalid: { entityId: 'bukan-uuid' } }),
    'SELECT (SELECT coalesce(sum(version), 0) FROM public.kb_pages) + (SELECT count(*) FROM public.kb_attachments) AS n',
  ),
);

describe('kb capture targets', () => {
  let spaceId: string;

  beforeAll(async () => {
    spaceId = (await makeSpace()).id;
  });

  it('newPage puts the quote first, keeps the template after it, sets the source and attaches files referenced by the content', async () => {
    const id = await captureItem({
      text: 'server down\n\nrestart nginx',
      url: 'https://x.id/a',
      files: [await png(), await pdf()],
    });
    const result = await newPage(id, spaceId);
    expect(result).toMatchObject({ kind: 'kb.page', title: 'Server down' });
    const page = await getPage(result.entityId);
    const blocks = page.content.content ?? [];
    expect(blocks.slice(0, 4).map((block) => block.type)).toEqual(['blockquote', 'attachment', 'attachment', 'heading']);
    expect(blocks[0]?.content).toHaveLength(4);
    expect(blocks[3]?.content?.[0]?.text).toBe('Tujuan');
    expect(page.context.source).toBe('Grup WA Tim Infra');
    expect(page.version).toBe(2);
    const attached = await read((tx) => api.attachments.listForPage(tx, result.entityId));
    expect(attached.map(({ filename, pageId, referenced }) => ({ filename, pageId, referenced }))).toEqual([
      { filename: 'layar.png', pageId: result.entityId, referenced: true },
      { filename: 'laporan.pdf', pageId: result.entityId, referenced: true },
    ]);
    expect(blocks.slice(1, 3).map((block) => block.attrs?.attachmentId)).toEqual(attached.map((view) => view.id));
    expect(
      await asMigrator(async (client) =>
        (await client.query('SELECT title, body_text FROM public.search_documents WHERE entity_id = $1', [result.entityId]))
          .rows[0],
      ),
    ).toMatchObject({ title: 'Server down', body_text: expect.stringContaining('restart nginx') });
    expect(await itemOf(id)).toMatchObject({ status: 'triaged', resultEntityId: result.entityId, files: [] });
  });

  it('newPage nests under the chosen parent and leaves the source empty without a label', async () => {
    const parentId = await makePage(spaceId, 'Induk');
    const result = await newPage(await captureItem({ sourceLabel: null }), spaceId, { parentId, title: 'Anak' });
    expect((await read((tx) => tree.get(tx, result.entityId))).parentId).toBe(parentId);
    expect((await getPage(result.entityId)).context.source).toBeNull();
  });

  it('appendToPage adds a callout at the end and attaches files to that page', async () => {
    const pageId = await makePage(spaceId);
    await save(pageId, 1, textDocument('Isi lama'));
    const id = await captureItem({ text: 'deploy jam 9', files: [await png()] });
    expect(await append(id, pageId)).toMatchObject({ entityId: pageId, kind: 'kb.page' });
    const page = await getPage(pageId);
    const blocks = page.content.content ?? [];
    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'callout']);
    const [attached] = await read((tx) => api.attachments.listForPage(tx, pageId));
    expect(attached).toMatchObject({ filename: 'layar.png', pageId, referenced: true });
    expect(blocks[1]?.content?.map((block) => block.content?.[0]?.text ?? block.attrs?.attachmentId)).toEqual([
      '📥 Grup WA Tim Infra · 4 Des 2026',
      'deploy jam 9',
      attached?.id,
    ]);
    expect(page.context.source).toBeNull();
    expect(page.version).toBe(3);
  });

  it('append bumps the version so a save from the older base conflicts', async () => {
    const pageId = await makePage(spaceId);
    const before = (await getPage(pageId)).version;
    await append(await captureItem({ text: 'tambahan' }), pageId);
    await expect(save(pageId, before, textDocument('draf tab lama'))).rejects.toMatchObject({ code: 'page_conflict' });
    expect(JSON.stringify((await getPage(pageId)).content)).toContain('tambahan');
  });

  it('append to a trashed page rolls the whole triage back', async () => {
    const pageId = await makePage(spaceId);
    await write((tx) => tree.trash(tx, pageId));
    const attachments = () => numberOf('SELECT count(*) AS n FROM public.kb_attachments');
    const before = await attachments();
    for (const files of [[await png()], []]) {
      const id = await captureItem({ files });
      await expect(append(id, pageId)).rejects.toMatchObject({ code: 'page_in_trash' });
      expect(await itemOf(id)).toMatchObject({ status: 'new', resultEntityId: null });
      expect((await itemOf(id)).files).toHaveLength(files.length);
    }
    expect(await attachments()).toBe(before);
    expect((await getPage(pageId)).version).toBe(1);
  });

  it('append refuses a page in an archived space with or without files and changes nothing', async () => {
    const archived = (await makeSpace()).id;
    const pageId = await makePage(archived);
    await write((tx) => spaces.archive(tx, archived));
    for (const files of [[], [await png()]]) {
      const id = await captureItem({ files });
      await expect(append(id, pageId)).rejects.toMatchObject({ code: 'space_archived' });
      expect(await itemOf(id)).toMatchObject({ status: 'new', resultEntityId: null });
    }
    expect((await getPage(pageId)).version).toBe(1);
  });

  it('append to something that is not a page is refused', async () => {
    const pageId = await makePage(spaceId);
    await append(await captureItem({ files: [await png()] }), pageId);
    const [attached] = await read((tx) => api.attachments.listForPage(tx, pageId));
    for (const entityId of [attached?.id, crypto.randomUUID()]) {
      const id = await captureItem();
      await expect(append(id, entityId ?? '')).rejects.toMatchObject({ code: 'page_not_found' });
      expect((await itemOf(id)).status).toBe('new');
    }
  });

  it('append that would pass 5 MB is refused with page_too_large', async () => {
    const pageId = await makePage(spaceId);
    await save(pageId, 1, textDocument('a'.repeat(PAGE_SAVE_MAX_BYTES - 50_000)));
    const id = await captureItem({ text: 'b'.repeat(100_000), files: [await png()] });
    await expect(append(id, pageId)).rejects.toMatchObject({ code: 'page_too_large' });
    expect((await getPage(pageId)).version).toBe(2);
    expect(await read((tx) => api.attachments.listForPage(tx, pageId))).toEqual([]);
    expect((await itemOf(id)).files).toHaveLength(1);
  });

  it('an attachment from a capture has extraction pending for a PDF and unsupported for an image', async () => {
    const result = await newPage(await captureItem({ files: [await png(), await pdf()] }), spaceId);
    const attached = await read((tx) => api.attachments.listForPage(tx, result.entityId));
    expect(attached.map((view) => view.extraction)).toEqual(['unsupported', 'pending']);
  });

  it('appending a file does not deadlock with orphan cleanup on the same page', async () => {
    const pageId = await makePage(spaceId);
    const orphan = await registerOrphan(pageId);
    const id = await captureItem({ files: [await pdf()] });
    let appending: Promise<unknown> = Promise.resolve();
    await write(async (tx) => {
      // The first statement of the cleanup, held while the append starts.
      await lockOwnerTree(tx);
      appending = append(id, pageId);
      await waitForLockWait();
      expect(await api.attachments.trashOrphans(tx, { pageId, attachmentIds: [orphan] })).toEqual({ trashed: 1 });
    });
    await expect(appending).resolves.toMatchObject({ entityId: pageId });
  });

  it('appending a file while the page is trashed and purged ends without a deadlock', async () => {
    const pageId = await makePage(spaceId);
    const id = await captureItem({ files: [await png()] });
    const [file] = (await itemOf(id)).files;
    const { blobSha256 } = await read((tx) => capture.file(tx, file?.id ?? ''));
    let purging: Promise<unknown> = Promise.resolve();
    const appending = write(async (tx) => {
      // The two steps of kb.appendToPage, with a Trash purge of the same page started between them.
      await api.pages.lockCaptureDestination(tx, pageId);
      purging = write(async (purge) => {
        await tree.trash(purge, pageId);
        await tree.purge(purge, pageId);
      });
      await waitForLockWait();
      return api.attachments.attachBlob(tx, {
        pageId,
        sha256: blobSha256,
        size: file?.size ?? 1,
        filename: 'layar.png',
        mime: 'image/png',
      });
    });
    await expect(appending).resolves.toEqual(expect.any(String));
    await expect(purging).resolves.toBeUndefined();
  });

  it('a target with files waits for the blob lock before it takes the tree lock, even outside triage', async () => {
    const pageId = await makePage(spaceId);
    const item = await contractItem();
    const target = targets.find((candidate) => candidate.id === KB_APPEND_TARGET);
    if (target === undefined) throw new Error('missing kb.appendToPage');
    let committing: Promise<unknown> = Promise.resolve();
    await write(async (tx) => {
      await blobs.lock(tx);
      committing = write((commit) => target.commit(item, { entityId: pageId }, commit));
      await waitForLockWait();
      expect(await treeLockIsFree()).toBe(true);
    });
    await expect(committing).resolves.toEqual({ entityId: pageId });
  });

  it('a page save queues behind the tree lock and leaves the page row free meanwhile', async () => {
    const pageId = await makePage(spaceId);
    let saving: Promise<unknown> = Promise.resolve();
    await write(async (tx) => {
      await lockOwnerTree(tx);
      saving = save(pageId, 1, textDocument('disimpan'));
      await waitForLockWait();
      expect(await pageRowIsFree(pageId)).toBe(true);
    });
    await expect(saving).resolves.toMatchObject({ version: 2 });
  });

  it('orphan cleanup queues behind the tree lock and leaves the page row free meanwhile', async () => {
    const pageId = await makePage(spaceId);
    const orphan = await registerOrphan(pageId);
    let cleaning: Promise<unknown> = Promise.resolve();
    await write(async (tx) => {
      await lockOwnerTree(tx);
      cleaning = write((cleanup) => api.attachments.trashOrphans(cleanup, { pageId, attachmentIds: [orphan] }));
      await waitForLockWait();
      expect(await pageRowIsFree(pageId)).toBe(true);
    });
    await expect(cleaning).resolves.toEqual({ trashed: 1 });
  });

  it('owner B cannot put its capture into owner A pages, spaces or note types', async () => {
    const pageId = await makePage(spaceId);
    const spaceB = (await makeSpace(scopeB())).id;
    const runbookA = await noteTypeId('runbook');
    const runbookB = await noteTypeId('runbook', scopeB());
    const attempt = async (targetId: string, input: unknown) =>
      triage(await captureItem({}, scopeB()), targetId, input, scopeB());
    await expect(attempt(KB_APPEND_TARGET, { entityId: pageId })).rejects.toMatchObject({ code: 'page_not_found' });
    await expect(
      attempt(KB_NEW_PAGE_TARGET, { spaceId, parentId: null, noteTypeId: runbookB, title: 'X' }),
    ).rejects.toMatchObject({ code: 'space_not_found' });
    await expect(
      attempt(KB_NEW_PAGE_TARGET, { spaceId: spaceB, parentId: null, noteTypeId: runbookA, title: 'X' }),
    ).rejects.toMatchObject({ code: 'note_type_not_found' });
    expect((await getPage(pageId)).version).toBe(1);
  });
});

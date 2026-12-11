import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { ReadTx, WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import {
  PLATFORM_EVENTS,
  createBlobService,
  createEventPublisher,
  createLinkService,
  createReviewScheduleService,
  createSearchIndexer,
  createSearchService,
  createSpaceService,
  createTagService,
  createTreeService,
  platformHandlers,
} from '@archlin/platform/server';
import type { SearchDatabase, SearchDocumentsTable, SearchService } from '@archlin/platform/server';
import { searchProviderContract } from '@archlin/testing/contracts';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createFakeEmbeddingProvider, createInMemoryStorage, FakeClock, noopLogger, SequenceIds } from '@archlin/testing/fakes';
import { fixtureMigrations } from '@archlin/testing/fixture-module';
import type { JSONContent } from '@tiptap/core';
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { knowledgeMigrations } from '../migrations';
import type { FieldDefinition } from '../shared/field-schema';
import type { ContextFields } from '../shared/inputs';
import { createKnowledgeApi } from './api';
import { createKnowledgeModule, PAGE_KIND } from './module';
import type { KnowledgeDatabase } from './schema';
import { seedSystemNoteTypes } from './seed';

const NOW = new Date('2026-11-26T08:00:00.000Z');
const EMPTY_CONTEXT: ContextFields = { summary: null, whenToUse: null, source: null, aliases: [] };

const clock = new FakeClock(NOW);
const registry = buildRegistry([createKnowledgeModule({ ids: systemIds })], PLATFORM_EVENTS, platformHandlers({ clock }));
const search = createSearchIndexer({ registry, clock });
const ids = new SequenceIds();
const storage = createInMemoryStorage(clock);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const tags = createTagService({ tree, ids: systemIds, clock });
const links = createLinkService({ registry, ids: systemIds, clock });
const schedules = createReviewScheduleService({ clock, ids: systemIds });
const blobs = createBlobService({ registry, files: storage, clock });
const api = createKnowledgeApi({ tree, tags, links, blobs, search, publisher, schedules, clock, ids });

type DocRow = Selectable<SearchDocumentsTable>;

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let searchService: SearchService;
let spaceId: string;
let runbookId: string;
let quickNoteId: string;

const scope = () => issueOwnerScope(ownerA);
const write = <T>(work: (tx: WriteTx) => Promise<T>) => uow.write(scope(), work);
const read = <T>(work: (tx: ReadTx) => Promise<T>) => uow.read(scope(), work);

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations, knowledgeMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'search-providers-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
  searchService = createSearchService({
    uow,
    registry,
    provider: createFakeEmbeddingProvider(),
    settings: {
      weights: { fulltext: 1, fuzzy: 0.6, semantic: 1 },
      semanticThreshold: 0.8,
      fuzzyThreshold: 0.35,
      strategyTimeoutMs: 300,
      embedding: { model: 'multilingual-e5-small', dimensions: 384 },
    },
    clock,
    ids: systemIds,
    logger: noopLogger,
  });
  await write((tx) => seedSystemNoteTypes(sqlFor<KnowledgeDatabase>(tx), ownerA, systemIds, NOW));
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  clock.set(NOW);
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    await client.query('DELETE FROM public.entities');
    await client.query('DELETE FROM public.spaces');
    await client.query('DELETE FROM public.blobs');
  } finally {
    await client.end();
  }
  spaceId = (await write((tx) => spaces.create(tx, { name: 'Basis', icon: null }))).id;
  runbookId = await noteTypeId('runbook');
  quickNoteId = await noteTypeId('quick_note');
});

const noteTypeId = (key: string) =>
  read(async (tx) => {
    const row = await sqlFor<KnowledgeDatabase>(tx).selectFrom('kb_note_types').select('id').where('key', '=', key).executeTakeFirstOrThrow();
    return row.id;
  });

const createPage = (title: string, noteTypeIdOf = quickNoteId, inSpace = spaceId) =>
  write((tx) => api.pages.createPage(tx, { spaceId: inSpace, parentId: null, noteTypeId: noteTypeIdOf, placement: 'last', title }));

const savePage = async (pageId: string, input: { context?: Partial<ContextFields>; properties?: Record<string, string | number>; content?: JSONContent }) => {
  const view = await read((tx) => api.pages.getPage(tx, pageId));
  return write((tx) =>
    api.pages.savePage(tx, {
      entityId: pageId,
      baseVersion: view.version,
      title: view.title,
      content: input.content ?? view.content,
      context: { ...EMPTY_CONTEXT, ...input.context },
      properties: input.properties ?? {},
    }),
  );
};

const readDoc = (id: string): Promise<DocRow> =>
  read(async (tx) => {
    const row = await sqlFor<SearchDatabase>(tx).selectFrom('search_documents').selectAll().where('entity_id', '=', id).executeTakeFirst();
    if (row === undefined) throw new Error(`no search document for ${id}`);
    return row;
  });

const hasDoc = (id: string) =>
  read(async (tx) => {
    const rows = await sqlFor<SearchDatabase>(tx).selectFrom('search_documents').select('entity_id').where('entity_id', '=', id).execute();
    return rows.length > 0;
  });

const textFile = (value: string) => new TextEncoder().encode(value);

const stage = (bytes: Uint8Array) =>
  storage.stage(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    { maxBytes: 52_428_800 },
  );

const register = (pageId: string, filename: string, body = 'halo') =>
  write(async (tx) =>
    api.attachments.register(tx, {
      pageId,
      uploadId: ids.uuidv7(),
      filename,
      declaredMime: 'text/plain',
      staged: await stage(textFile(body)),
    }),
  );

const customType = (fieldSchema: FieldDefinition[]) =>
  write((tx) =>
    api.noteTypes.create(tx, {
      name: `Tipe ${ids.uuidv7().slice(-8)}`,
      icon: null,
      fieldSchema,
      template: { type: 'doc', content: [{ type: 'paragraph' }] },
      defaultReviewMode: 'none',
    }),
  );

const chunkSourceOf = (kind: string, entityId: string) =>
  read((tx) => {
    const provider = registry.searchProviderFor(kind);
    if (provider === undefined) throw new Error(`${kind} has no search provider`);
    return provider.toChunkSource(entityId, tx);
  });

const heading = (value: string) => ({ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: value }] });
const paragraph = (value: string) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] });

searchProviderContract('kb.page', async () => {
  const provider = registry.searchProviderFor('kb.page');
  if (provider === undefined) throw new Error('kb.page has no search provider');
  return {
    uow,
    scope: scope(),
    provider,
    createEntity: async (title) => {
      const space = await write((tx) => spaces.create(tx, { name: `Kontrak ${ids.uuidv7()}`, icon: null }));
      return (await createPage(title, quickNoteId, space.id)).entityId;
    },
    trashEntity: async (id) => {
      await write((tx) => tree.trash(tx, id));
    },
  };
});

searchProviderContract('kb.attachment', async () => {
  const provider = registry.searchProviderFor('kb.attachment');
  if (provider === undefined) throw new Error('kb.attachment has no search provider');
  return {
    uow,
    scope: scope(),
    provider,
    createEntity: async (title) => {
      const space = await write((tx) => spaces.create(tx, { name: `Lampiran ${ids.uuidv7()}`, icon: null }));
      const page = await createPage('Induk', quickNoteId, space.id);
      return (await register(page.entityId, title)).attachment.id;
    },
    trashEntity: async (id) => {
      await write((tx) => tree.trash(tx, id));
    },
  };
});

describe('kb search documents', () => {
  it('a new page is searchable by title before its first save', async () => {
    const { entityId } = await createPage('Deploy ke production', runbookId);
    expect(await readDoc(entityId)).toMatchObject({
      kind: 'kb.page',
      title: 'Deploy ke production',
      facets: { noteTypeId: runbookId, tagIds: [] },
      embed_seq: '1',
    });
  });

  it('saving puts summary, when to use and B fields into context and source and C fields into body', async () => {
    const { entityId } = await createPage('Deploy', runbookId);
    await savePage(entityId, {
      context: { summary: 'S', whenToUse: 'W', source: 'Grup WA', aliases: ['naikin ke prod'] },
      properties: { system: 'Postgres', rollback: 'pg_restore' },
    });
    const doc = await readDoc(entityId);
    expect(doc).toMatchObject({ context_text: 'S\nW\nPostgres', aliases_text: 'naikin ke prod', summary: 'S' });
    expect(doc.body_text).toMatch(/Grup WA\npg_restore$/);
  });

  it('the content of the page reaches the body and a new save asks for a new embedding', async () => {
    const { entityId } = await createPage('Catatan');
    await savePage(entityId, { content: { type: 'doc', content: [paragraph('langkah rotasi kunci')] } });
    expect(await readDoc(entityId)).toMatchObject({ body_text: 'langkah rotasi kunci', embed_seq: '2' });
  });

  it('a page title change reaches the document through the rename', async () => {
    const { entityId } = await createPage('Lama');
    await write((tx) => api.pages.renamePage(tx, { entityId, title: 'Baru' }));
    expect((await readDoc(entityId)).title).toBe('Baru');
  });

  it('tags land in the facets of the page', async () => {
    const { entityId } = await createPage('Bertag');
    await write((tx) => tags.setForEntity(tx, entityId, ['infra', 'prod']));
    expect(((await readDoc(entityId)).facets as { tagIds: string[] }).tagIds).toHaveLength(2);
  });

  it('changing the note type of a page updates the facet', async () => {
    const { entityId } = await createPage('Pindah', quickNoteId);
    const view = await read((tx) => api.pages.getPage(tx, entityId));
    await write((tx) => api.pages.changeNoteType(tx, { entityId, baseVersion: view.version, noteTypeId: runbookId }));
    expect(await readDoc(entityId)).toMatchObject({ facets: { noteTypeId: runbookId } });
  });

  it('duplicate, linked page and uploaded attachment are indexed when created', async () => {
    const source = await createPage('Sumber', runbookId);
    await savePage(source.entityId, { context: { summary: 'ringkas' }, properties: { system: 'Redis' } });
    await write((tx) => tags.setForEntity(tx, source.entityId, ['infra']));
    const { attachment } = await register(source.entityId, 'catatan.txt', 'isi lampiran');

    const copy = await write((tx) => api.pages.duplicatePage(tx, { entityId: source.entityId, rootTitle: 'Salinan' }));
    expect(await readDoc(copy.entityId)).toMatchObject({
      title: 'Salinan',
      context_text: 'ringkas\nRedis',
      facets: { noteTypeId: runbookId, tagIds: [expect.any(String)] },
    });

    const linked = await write((tx) => api.pages.createLinkedPage(tx, { sourceEntityId: source.entityId, title: 'Halaman tertaut' }));
    expect(await readDoc(linked.entityId)).toMatchObject({ title: 'Halaman tertaut' });

    expect(await readDoc(attachment.id)).toMatchObject({ kind: 'kb.attachment', title: 'catatan.txt', body_text: '', facets: { noteTypeId: null } });

    const [copiedAttachment] = await read((tx) => api.attachments.listForPage(tx, copy.entityId));
    if (copiedAttachment === undefined) throw new Error('missing attachment copy');
    expect(copiedAttachment.id).not.toBe(attachment.id);
    expect(await readDoc(copiedAttachment.id)).toMatchObject({ title: 'catatan.txt' });
  });

  it('extracted attachment text reaches the body after extraction finishes', async () => {
    const page = await createPage('Induk');
    const { attachment } = await register(page.entityId, 'laporan.txt');
    await write(async (tx) => {
      await sql`update kb_attachments set extraction_status = 'done', extracted_text = ${'isi dokumen hasil ekstraksi'}
                where entity_id = ${attachment.id}`.execute(sqlFor<KnowledgeDatabase>(tx));
      await tree.touch(tx, attachment.id, ['extractedText']);
    });
    expect(await readDoc(attachment.id)).toMatchObject({ body_text: 'isi dokumen hasil ekstraksi', embed_seq: '2' });
  });

  it('changing a field weight marks every page of that type stale and leaves other types alone', async () => {
    const custom = await customType([{ key: 'system', label: 'Sistem', type: 'text', searchWeight: 'B' }]);
    const page = await createPage('Bertipe', custom.id);
    const other = await createPage('Catatan', quickNoteId);
    const fieldSchema = [{ key: 'system', label: 'Sistem', type: 'text' as const, searchWeight: 'C' as const }];
    await write((tx) => api.noteTypes.update(tx, { id: custom.id, baseRevision: custom.revision, fieldSchema }));
    expect((await readDoc(page.entityId)).keyword_stale).toBe(true);
    expect((await readDoc(other.entityId)).keyword_stale).toBe(false);
  });

  it('renaming a note type does not mark its pages stale', async () => {
    const custom = await customType([]);
    const page = await createPage('Bertipe', custom.id);
    await write((tx) => api.noteTypes.update(tx, { id: custom.id, baseRevision: custom.revision, name: 'Nama baru' }));
    expect((await readDoc(page.entityId)).keyword_stale).toBe(false);
  });

  it('deleting a note type with reassign moves the facet of a trashed page too', async () => {
    const custom = await customType([]);
    const alive = await createPage('Hidup', custom.id);
    const trashed = await createPage('Terhapus', custom.id);
    await write((tx) => tree.trash(tx, trashed.entityId));
    await write((tx) => api.noteTypes.remove(tx, { id: custom.id, reassignTo: quickNoteId }));
    expect(await readDoc(alive.entityId)).toMatchObject({ facets: { noteTypeId: quickNoteId } });
    expect(await readDoc(trashed.entityId)).toMatchObject({ facets: { noteTypeId: quickNoteId } });
  });

  it('a trashed page keeps its document and purge removes it', async () => {
    const { entityId } = await createPage('Sementara');
    const { rootId } = await write((tx) => tree.trash(tx, entityId));
    expect(await hasDoc(entityId)).toBe(true);
    await write((tx) => tree.purge(tx, rootId));
    expect(await hasDoc(entityId)).toBe(false);
  });
});

describe('kb chunk source', () => {
  it('a page splits its content by heading and adds the field text as one more section', async () => {
    const { entityId } = await createPage('Deploy', runbookId);
    await savePage(entityId, {
      content: { type: 'doc', content: [heading('Tujuan'), paragraph('Naikkan rilis')] },
      context: { summary: 'S', whenToUse: 'W', source: 'Grup WA', aliases: ['a', 'b'] },
      properties: { system: 'Postgres', rollback: 'pg_restore' },
    });
    const source = await chunkSourceOf('kb.page', entityId);
    expect(source).toEqual({
      title: 'Deploy',
      contextText: 'a, b\nS\nW\nPostgres',
      sections: [
        { headingPath: 'Tujuan', text: 'Naikkan rilis' },
        { headingPath: '', text: 'Grup WA\npg_restore' },
      ],
    });
  });

  it('an attachment is one section with its extracted text', async () => {
    const page = await createPage('Induk');
    const { attachment } = await register(page.entityId, 'laporan.txt');
    const source = await chunkSourceOf('kb.attachment', attachment.id);
    expect(source).toEqual({ title: 'laporan.txt', contextText: '', sections: [{ headingPath: '', text: '' }] });
  });
});

describe('suggestTitles for pages', () => {
  const suggest = (q: string, excludeId: string | null = null) =>
    read((tx) => searchService.suggestTitles(tx, { q, kinds: [PAGE_KIND], activeSpaceId: spaceId, excludeId }));
  const makeSpace = (name: string) => write((tx) => spaces.create(tx, { name, icon: null }));

  it('puts exact title matches first so they are never cut off by the limit', async () => {
    const otherSpace = await makeSpace('Lain');
    const exact = await createPage('Rapat', quickNoteId, otherSpace.id);
    for (let index = 0; index < 10; index += 1) await createPage(`Rapat mingguan ${index}`);
    const found = await suggest('rapat');
    expect(found).toHaveLength(10);
    expect(found[0]?.entityId).toBe(exact.entityId);
  });

  it('finds by title or alias, current space first, and escapes LIKE characters', async () => {
    const otherSpace = await makeSpace('Lain');
    const other = await createPage('Deploy ke production', quickNoteId, otherSpace.id);
    const here = await createPage('Deploy staging');
    await savePage(here.entityId, { context: { aliases: ['rilis'] } });
    await createPage('100% selesai');
    expect((await suggest('deploy')).map((suggestion) => suggestion.entityId)).toEqual([here.entityId, other.entityId]);
    expect((await suggest('rilis')).map((suggestion) => suggestion.entityId)).toEqual([here.entityId]);
    expect((await suggest('0%')).map((suggestion) => suggestion.title)).toEqual(['100% selesai']);
    expect((await suggest('_')).length).toBe(0);
  });

  it('ignores accents, trashed pages, archived spaces and the excluded page', async () => {
    const cafe = await createPage('Café harian');
    const trashed = await createPage('Cafe lama');
    await write((tx) => tree.trash(tx, trashed.entityId));
    const archivedSpace = await makeSpace('Arsip');
    await createPage('Cafe arsip', quickNoteId, archivedSpace.id);
    await write((tx) => spaces.archive(tx, archivedSpace.id));
    expect((await suggest('cafe')).map((suggestion) => suggestion.entityId)).toEqual([cafe.entityId]);
    expect(await suggest('cafe', cafe.entityId)).toEqual([]);
  });

  it('with an empty query lists the latest pages, current space first', async () => {
    const otherSpace = await makeSpace('Lain');
    const other = await createPage('Di tempat lain', quickNoteId, otherSpace.id);
    const here = await createPage('Di sini');
    expect((await suggest('')).map((suggestion) => suggestion.entityId)).toEqual([here.entityId, other.entityId]);
  });

  it('owner B cannot suggest pages of owner A', async () => {
    await createPage('Rahasia A');
    const scopeB = issueOwnerScope(ownerB);
    const spaceB = (await uow.write(scopeB, (tx) => spaces.create(tx, { name: 'B', icon: null }))).id;
    const found = await uow.read(scopeB, (tx) =>
      searchService.suggestTitles(tx, { q: 'rahasia', kinds: [PAGE_KIND], activeSpaceId: spaceB, excludeId: null }),
    );
    expect(found).toEqual([]);
  });
});

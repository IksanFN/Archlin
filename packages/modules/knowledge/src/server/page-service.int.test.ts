import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { ReadTx, WriteTx } from '@archlin/kernel';
import type { JSONContent } from '@tiptap/core';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import {
  PLATFORM_EVENTS,
  createBlobService,
  createEventPublisher,
  createLinkService,
  createSearchIndexer,
  createSpaceService,
  createTagService,
  createTreeService,
  platformHandlers,
} from '@archlin/platform/server';
import type { EntitiesDatabase } from '@archlin/platform/server';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createInMemoryStorage, FakeClock, SequenceIds } from '@archlin/testing/fakes';
import { fixtureMigrations } from '@archlin/testing/fixture-module';
import { pdfFixture } from '@archlin/testing/files';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { knowledgeMigrations } from '../migrations';
import type { SavePageInput } from '../shared/inputs';
import { createKnowledgeApi } from './api';
import { createKnowledgeModule } from './module';
import type { KnowledgeDatabase } from './schema';
import { seedSystemNoteTypes } from './seed';
import { SYSTEM_NOTE_TYPES } from './system-note-types';

const NOW = new Date('2026-11-12T00:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const EMPTY_CONTEXT = { summary: null, whenToUse: null, source: null, aliases: [] as string[] };

const clock = new FakeClock(NOW);
const registry = buildRegistry([createKnowledgeModule({ ids: systemIds })], PLATFORM_EVENTS, platformHandlers({ clock }));
const search = createSearchIndexer({ registry, clock });
const ids = new SequenceIds();
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const tags = createTagService({ tree, ids: systemIds, clock });
const links = createLinkService({ registry, ids: systemIds, clock });
const storage = createInMemoryStorage(clock);
const blobs = createBlobService({ registry, files: storage, clock });
const api = createKnowledgeApi({ tree, tags, links, blobs, publisher, clock, ids, search });

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations, knowledgeMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'page-service-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
  await uow.write(issueOwnerScope(ownerA), (tx) =>
    seedSystemNoteTypes(sqlFor<KnowledgeDatabase>(tx), ownerA, systemIds, NOW),
  );
  await uow.write(issueOwnerScope(ownerB), (tx) =>
    seedSystemNoteTypes(sqlFor<KnowledgeDatabase>(tx), ownerB, systemIds, NOW),
  );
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
  } finally {
    await client.end();
  }
});

const scopeA = () => issueOwnerScope(ownerA);
const scopeB = () => issueOwnerScope(ownerB);

const kb = () => sqlFor<KnowledgeDatabase>;

async function makeSpace() {
  return uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Basis', icon: null }));
}

async function noteTypeId(key: string, scope = scopeA()) {
  return uow.read(scope, async (tx) => {
    const row = await kb()(tx)
      .selectFrom('kb_note_types')
      .select('id')
      .where('key', '=', key)
      .executeTakeFirst();
    if (!row) throw new Error(`missing note type ${key}`);
    return row.id;
  });
}

async function createPage(spaceId: string, noteTypeKey = 'runbook', parentId: string | null = null) {
  const noteType = await noteTypeId(noteTypeKey);
  return uow.write(scopeA(), (tx) =>
    api.pages.createPage(tx, { spaceId, parentId, noteTypeId: noteType, placement: 'last' }),
  );
}

function paragraph(text: string) {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

const javascriptLink = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'x',
          marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
        },
      ],
    },
  ],
};

describe('PageService', () => {
  it('creates a runbook page from its template at version 1', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    expect(created.spaceSlug).toBe(space.slug);

    const page = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    const runbook = SYSTEM_NOTE_TYPES.find((type) => type.key === 'runbook');
    expect(runbook).toBeDefined();
    expect(page).toMatchObject({
      entityId: created.entityId,
      spaceId: space.id,
      spaceSlug: space.slug,
      title: '',
      version: 1,
      properties: {},
      context: EMPTY_CONTEXT,
      missingRequired: [],
      legacyKeys: [],
      tags: [],
      deletedAt: null,
      trashRootId: null,
      showContextNudge: false,
    });
    expect(page.noteType).toMatchObject({ key: 'runbook', name: 'Runbook', schemaVersion: 1 });
    expect(page.content).toEqual(runbook?.template);
  });

  it('creates pages nested five levels deep', async () => {
    const space = await makeSpace();
    const chain: string[] = [];
    let parentId: string | null = null;
    await uow.write(scopeA(), async (tx) => {
      const noteType = await kb()(tx)
        .selectFrom('kb_note_types')
        .select('id')
        .where('key', '=', 'quick_note')
        .executeTakeFirst();
      if (!noteType) throw new Error('missing quick_note');
      for (let level = 1; level <= 5; level += 1) {
        const created = await api.pages.createPage(tx, {
          spaceId: space.id,
          parentId,
          noteTypeId: noteType.id,
          placement: 'last',
        });
        chain.push(created.entityId);
        parentId = created.entityId;
      }
    });
    expect(chain).toHaveLength(5);

    const roots = await uow.read(scopeA(), (tx) => tree.children(tx, { spaceId: space.id, parentId: null }));
    expect(roots.map((node) => node.id)).toEqual([chain[0]]);
    for (let i = 0; i < 4; i += 1) {
      const parent = chain[i];
      const child = chain[i + 1];
      if (parent === undefined || child === undefined) throw new Error('missing chain node');
      const kids = await uow.read(scopeA(), (tx) => tree.children(tx, { spaceId: space.id, parentId: parent }));
      expect(kids.map((node) => node.id)).toEqual([child]);
    }
  });

  it('save bumps the version and derives plain text on the server', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    const content = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Tujuan' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'isi' }] },
      ],
    };
    const saved = await uow.write(scopeA(), (tx) =>
      api.pages.savePage(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        title: 'Rollback Postgres 16',
        content,
        context: EMPTY_CONTEXT,
        properties: {},
      }),
    );
    expect(saved).toMatchObject({ status: 'saved', version: 2 });

    const text = await uow.read(scopeA(), async (tx) => {
      const row = await kb()(tx)
        .selectFrom('kb_pages')
        .select('content_text')
        .where('entity_id', '=', created.entityId)
        .executeTakeFirst();
      return row?.content_text;
    });
    expect(text).toBe('Tujuan\nisi');

    const page = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    expect(page).toMatchObject({ version: 2, title: 'Rollback Postgres 16' });
  });

  it('save stores the normalized document without unknown keys', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    const raw = { type: 'doc', junk: { a: 1 }, content: paragraph('isi').content };
    const save = () =>
      uow.write(scopeA(), (tx) =>
        api.pages.savePage(tx, {
          entityId: created.entityId,
          baseVersion: 1,
          title: 'Judul',
          content: raw,
          context: EMPTY_CONTEXT,
          properties: {},
        }),
      );
    await expect(save()).resolves.toMatchObject({ status: 'saved', version: 2 });
    const stored = await uow.read(scopeA(), async (tx) => {
      const row = await kb()(tx)
        .selectFrom('kb_pages')
        .select('content')
        .where('entity_id', '=', created.entityId)
        .executeTakeFirst();
      return row?.content;
    });
    expect(stored).toEqual(paragraph('isi'));
    await expect(save()).resolves.toMatchObject({ status: 'unchanged', version: 2 });
  });

  it('saving a new page back from getPage returns unchanged', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    const page = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    const result = await uow.write(scopeA(), (tx) =>
      api.pages.savePage(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        title: page.title,
        content: page.content,
        context: page.context,
        properties: page.properties,
      }),
    );
    expect(result).toMatchObject({ status: 'unchanged', version: 1 });
  });

  it('save with a stale base version is rejected with page_conflict and currentVersion', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    await uow.write(scopeA(), (tx) =>
      api.pages.savePage(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        title: 'Pertama',
        content: paragraph('satu'),
        context: EMPTY_CONTEXT,
        properties: {},
      }),
    );
    await expect(
      uow.write(scopeA(), (tx) =>
        api.pages.savePage(tx, {
          entityId: created.entityId,
          baseVersion: 1,
          title: 'Kedua',
          content: paragraph('dua'),
          context: EMPTY_CONTEXT,
          properties: {},
        }),
      ),
    ).rejects.toMatchObject({ code: 'page_conflict', details: { currentVersion: 2 } });
  });

  it('retrying a committed save with the old base version returns unchanged', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    const page = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    const save = (input: Pick<SavePageInput, 'baseVersion' | 'title'>) =>
      uow.write(scopeA(), (tx) =>
        api.pages.savePage(tx, {
          entityId: created.entityId,
          content: page.content,
          context: page.context,
          properties: {},
          ...input,
        }),
      );

    const first = await save({ baseVersion: 1, title: 'Rollback Postgres 16' });
    expect(first).toMatchObject({ status: 'saved', version: 2 });
    await expect(save({ baseVersion: 1, title: 'Rollback Postgres 16' })).resolves.toMatchObject({
      status: 'unchanged',
      version: 2,
    });
  });

  it('parallel saves from the same base version: one saves, the other conflicts', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    const results = await Promise.allSettled([
      uow.write(scopeA(), (tx) =>
        api.pages.savePage(tx, {
          entityId: created.entityId,
          baseVersion: 1,
          title: 'A',
          content: paragraph('a'),
          context: EMPTY_CONTEXT,
          properties: {},
        }),
      ),
      uow.write(scopeA(), (tx) =>
        api.pages.savePage(tx, {
          entityId: created.entityId,
          baseVersion: 1,
          title: 'B',
          content: paragraph('b'),
          context: EMPTY_CONTEXT,
          properties: {},
        }),
      ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')?.reason).toMatchObject({
      code: 'page_conflict',
      details: { currentVersion: 2 },
    });
  });

  it('saving a page that is in trash is rejected with page_in_trash', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    await uow.write(scopeA(), (tx) => tree.trash(tx, created.entityId));
    await expect(
      uow.write(scopeA(), (tx) =>
        api.pages.savePage(tx, {
          entityId: created.entityId,
          baseVersion: 1,
          title: 'Sampah',
          content: paragraph('x'),
          context: EMPTY_CONTEXT,
          properties: {},
        }),
      ),
    ).rejects.toMatchObject({ code: 'page_in_trash' });
  });

  it('save rejects a select value outside the options', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    const page = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    await expect(
      uow.write(scopeA(), (tx) =>
        api.pages.savePage(tx, {
          entityId: created.entityId,
          baseVersion: 1,
          title: page.title,
          content: page.content,
          context: page.context,
          properties: { risk: 'kritis' },
        }),
      ),
    ).rejects.toMatchObject({
      code: 'invalid_input',
      details: { issues: [{ path: 'properties.risk', message: 'invalid_property' }] },
    });
  });

  it('save keeps a legacy property value untouched', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    await uow.write(scopeA(), async (tx) => {
      await kb()(tx)
        .updateTable('kb_pages')
        .set({ properties: JSON.stringify({ risk: 'kritis' }) })
        .where('entity_id', '=', created.entityId)
        .execute();
    });
    const page = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    const saved = await uow.write(scopeA(), (tx) =>
      api.pages.savePage(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        title: 'Legacy',
        content: page.content,
        context: page.context,
        properties: { risk: 'kritis' },
      }),
    );
    expect(saved).toMatchObject({ status: 'saved', version: 2 });
    const after = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    expect(after.properties).toEqual({ risk: 'kritis' });
    expect(after.legacyKeys).toEqual(['risk']);
  });

  it('save rejects a javascript link with unsafe_url', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    await expect(
      uow.write(scopeA(), (tx) =>
        api.pages.savePage(tx, {
          entityId: created.entityId,
          baseVersion: 1,
          title: 'Tautan',
          content: javascriptLink,
          context: EMPTY_CONTEXT,
          properties: {},
        }),
      ),
    ).rejects.toMatchObject({
      code: 'unsafe_url',
      details: { issues: [{ path: 'content', message: 'unsafe_url' }] },
    });
  });

  it('rename from the tree bumps the version so a stale editor save conflicts', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    const renamed = await uow.write(scopeA(), (tx) =>
      api.pages.renamePage(tx, { entityId: created.entityId, title: 'Dari pohon' }),
    );
    expect(renamed).toEqual({ version: 2 });

    const page = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    expect(page).toMatchObject({ title: 'Dari pohon', version: 2 });

    await expect(
      uow.write(scopeA(), (tx) =>
        api.pages.savePage(tx, {
          entityId: created.entityId,
          baseVersion: 1,
          title: 'Editor',
          content: page.content,
          context: page.context,
          properties: {},
        }),
      ),
    ).rejects.toMatchObject({ code: 'page_conflict', details: { currentVersion: 2 } });
  });

  it('overwrite stores the server copy as a conflict version, then writes', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    await uow.write(scopeA(), (tx) =>
      api.pages.savePage(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        title: 'Salinan server',
        content: paragraph('server'),
        context: EMPTY_CONTEXT,
        properties: {},
      }),
    );

    const overwritten = await uow.write(scopeA(), (tx) =>
      api.pages.overwritePage(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        seenVersion: 2,
        title: 'Salinan klien',
        content: paragraph('klien'),
        context: EMPTY_CONTEXT,
        properties: {},
      }),
    );
    expect(overwritten).toMatchObject({ status: 'saved', version: 3 });

    const page = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    expect(page).toMatchObject({ title: 'Salinan klien', version: 3 });

    const versions = await uow.read(scopeA(), (tx) =>
      kb()(tx)
        .selectFrom('kb_page_versions')
        .select(['version', 'title', 'reason', 'content_text'])
        .where('entity_id', '=', created.entityId)
        .execute(),
    );
    expect(versions).toEqual([
      expect.objectContaining({ version: 2, title: 'Salinan server', reason: 'conflict', content_text: 'server' }),
    ]);
  });

  it('overwrite after a third change is rejected again', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    await uow.write(scopeA(), (tx) =>
      api.pages.savePage(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        title: 'Satu',
        content: paragraph('satu'),
        context: EMPTY_CONTEXT,
        properties: {},
      }),
    );
    await uow.write(scopeA(), (tx) =>
      api.pages.savePage(tx, {
        entityId: created.entityId,
        baseVersion: 2,
        title: 'Dua',
        content: paragraph('dua'),
        context: EMPTY_CONTEXT,
        properties: {},
      }),
    );
    await expect(
      uow.write(scopeA(), (tx) =>
        api.pages.overwritePage(tx, {
          entityId: created.entityId,
          baseVersion: 2,
          seenVersion: 2,
          title: 'Tiga',
          content: paragraph('tiga'),
          context: EMPTY_CONTEXT,
          properties: {},
        }),
      ),
    ).rejects.toMatchObject({ code: 'page_conflict', details: { currentVersion: 3 } });
  });

  it('a conflict copy is stored even when the page is in trash', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    const page = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    await uow.write(scopeA(), (tx) => tree.trash(tx, created.entityId));

    const copy = await uow.write(scopeA(), (tx) =>
      api.pages.saveConflictCopy(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        title: 'Draf konflik',
        content: paragraph('konflik'),
        context: EMPTY_CONTEXT,
        properties: {},
      }),
    );
    expect(copy.versionId).toEqual(expect.any(String));

    const versions = await uow.read(scopeA(), (tx) =>
      kb()(tx)
        .selectFrom('kb_page_versions')
        .select(['id', 'version', 'title', 'reason'])
        .where('entity_id', '=', created.entityId)
        .execute(),
    );
    expect(versions).toEqual([
      expect.objectContaining({
        id: copy.versionId,
        version: 1,
        title: 'Draf konflik',
        reason: 'conflict',
      }),
    ]);
    expect(page.version).toBe(1);
  });

  it('change note type keeps properties of keys the new type lacks', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    const page = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    await uow.write(scopeA(), (tx) =>
      api.pages.savePage(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        title: 'Runbook lama',
        content: page.content,
        context: page.context,
        properties: { system: 'postgres', risk: 'tinggi' },
      }),
    );
    const quickNote = await noteTypeId('quick_note');
    const changed = await uow.write(scopeA(), (tx) =>
      api.pages.changeNoteType(tx, {
        entityId: created.entityId,
        baseVersion: 2,
        noteTypeId: quickNote,
      }),
    );
    expect(changed.noteType.key).toBe('quick_note');
    expect(changed.version).toBe(3);
    expect(changed.properties).toEqual({ system: 'postgres', risk: 'tinggi' });
    expect(changed.content).toEqual(page.content);
  });

  it('getPage shows the context nudge only after a day without summary and when-to-use', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id, 'quick_note');
    const fresh = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    expect(fresh.showContextNudge).toBe(false);

    clock.advance(DAY_MS);
    const atDay = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    expect(atDay.showContextNudge).toBe(false);

    clock.advance(1);
    const overdue = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    expect(overdue.showContextNudge).toBe(true);

    await uow.write(scopeA(), (tx) =>
      api.pages.savePage(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        title: overdue.title,
        content: overdue.content,
        context: { ...EMPTY_CONTEXT, summary: 'Ringkasan' },
        properties: {},
      }),
    );
    const filled = await uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId));
    expect(filled.showContextNudge).toBe(false);
  });

  it('owner B gets page_not_found for a page of owner A', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    await expect(uow.read(scopeB(), (tx) => api.pages.getPage(tx, created.entityId))).rejects.toMatchObject({
      code: 'page_not_found',
    });
  });

  it('purging the entity removes the page and its versions', async () => {
    const space = await makeSpace();
    const created = await createPage(space.id);
    await uow.write(scopeA(), (tx) =>
      api.pages.saveConflictCopy(tx, {
        entityId: created.entityId,
        baseVersion: 1,
        title: 'Cadangan',
        content: paragraph('cadangan'),
        context: EMPTY_CONTEXT,
        properties: {},
      }),
    );
    await uow.write(scopeA(), (tx) => tree.trash(tx, created.entityId));
    await uow.write(scopeA(), (tx) => tree.purge(tx, created.entityId));

    await expect(uow.read(scopeA(), (tx) => api.pages.getPage(tx, created.entityId))).rejects.toMatchObject({
      code: 'page_not_found',
    });

    const leftover = await uow.read(scopeA(), async (tx) => {
      const pages = await kb()(tx)
        .selectFrom('kb_pages')
        .select('entity_id')
        .where('entity_id', '=', created.entityId)
        .execute();
      const versions = await kb()(tx)
        .selectFrom('kb_page_versions')
        .select('id')
        .where('entity_id', '=', created.entityId)
        .execute();
      return { pages, versions };
    });
    expect(leftover).toEqual({ pages: [], versions: [] });
  });
});

describe('PageService links', () => {
  let defaultSpaceId: string;
  let otherSpaceId: string;

  beforeEach(async () => {
    defaultSpaceId = (await uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Utama', icon: null }))).id;
    otherSpaceId = (await uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Lain', icon: null }))).id;
  });

  const wiki = (entityId: string | null, title: string) => ({ type: 'wikiLink', attrs: { entityId, title } });
  const docWith = (...inline: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content: inline }] });
  const read = <T>(work: (tx: ReadTx) => Promise<T>) => uow.read(scopeA(), work);
  const write = <T>(work: (tx: WriteTx) => Promise<T>) => uow.write(scopeA(), work);

  async function createPageTitled(title: string, spaceId = defaultSpaceId) {
    const noteType = await noteTypeId('quick_note');
    return write((tx) =>
      api.pages.createPage(tx, { spaceId, parentId: null, noteTypeId: noteType, placement: 'last', title }),
    );
  }

  async function save(page: { entityId: string }, content: unknown, patch: { aliases?: string[] } = {}) {
    const view = await read((tx) => api.pages.getPage(tx, page.entityId));
    return write((tx) =>
      api.pages.savePage(tx, {
        entityId: page.entityId,
        baseVersion: view.version,
        title: view.title,
        content: content as SavePageInput['content'],
        context: { ...view.context, aliases: patch.aliases ?? view.context.aliases },
        properties: view.properties,
      }),
    );
  }

  const rename = (page: { entityId: string }, title: string) =>
    write((tx) => api.pages.renamePage(tx, { entityId: page.entityId, title }));
  const screenOf = (page: { entityId: string }, recordView = false) =>
    write((tx) => api.pages.screen(tx, { entityId: page.entityId, recordView }));
  const suggest = (q: string, excludeId: string | null = null) =>
    read((tx) => api.pages.suggestPages(tx, { q, spaceId: defaultSpaceId, excludeId }));
  const pageVersionOf = async (page: { entityId: string }) =>
    (await read((tx) => api.pages.getPage(tx, page.entityId))).version;
  const viewCountOf = async (page: { entityId: string }) =>
    read(async (tx) => {
      const row = await sqlFor<EntitiesDatabase>(tx)
        .selectFrom('entities')
        .select('view_count')
        .where('id', '=', page.entityId)
        .executeTakeFirstOrThrow();
      return row.view_count;
    });

  it('creating a page with a title stores it', async () => {
    const created = await createPageTitled('  Rapat   mingguan ');
    expect((await read((tx) => api.pages.getPage(tx, created.entityId))).title).toBe('Rapat mingguan');
  });

  it('saving content with a wikiLink to an existing page links it and the target lists the source', async () => {
    const target = await createPageTitled('Rollback Postgres 16');
    const source = await createPageTitled('Checklist migrasi');
    await save(source, docWith(wiki(target.entityId, 'Rollback Postgres 16')));
    const screen = await screenOf(target);
    expect(screen.backlinks.map((link) => link.title)).toEqual(['Checklist migrasi']);
  });

  it('renaming the target keeps the link and the source shows the new title', async () => {
    const target = await createPageTitled('Rollback');
    const source = await createPageTitled('Checklist');
    await save(source, docWith(wiki(target.entityId, 'Rollback')));
    await rename(target, 'Rollback Postgres 16');
    expect((await screenOf(source)).linkTargets[0]?.target?.title).toBe('Rollback Postgres 16');
  });

  it('an unresolved link connects when a page with that title is created from it', async () => {
    const source = await createPageTitled('Catatan rapat');
    await save(source, docWith(wiki(null, 'Halaman Baru')));
    const created = await write((tx) =>
      api.pages.createLinkedPage(tx, { sourceEntityId: source.entityId, title: 'Halaman Baru' }),
    );
    expect((await screenOf(source)).linkTargets[0]).toMatchObject({
      key: 't:halaman baru',
      target: { id: created.entityId },
    });
    expect((await screenOf({ entityId: created.entityId })).backlinks.map((link) => link.sourceId)).toEqual([
      source.entityId,
    ]);
  });

  it('createLinkedPage links the page that came back from trash instead of creating a second one', async () => {
    const target = await createPageTitled('Rapat');
    await write((tx) => tree.trash(tx, target.entityId));
    const source = await createPageTitled('Agenda');
    await save(source, docWith(wiki(null, 'Rapat')));
    await write((tx) => tree.restore(tx, target.entityId));

    const linked = await write((tx) => api.pages.createLinkedPage(tx, { sourceEntityId: source.entityId, title: 'rapat' }));

    expect(linked.entityId).toBe(target.entityId);
    expect((await suggest('Rapat')).map((suggestion) => suggestion.entityId)).toEqual([target.entityId]);
    expect((await screenOf(source)).linkTargets[0]?.target?.id).toBe(target.entityId);
  });

  it('createLinkedPage never answers with the source page itself, as sync never links a page to itself by title', async () => {
    const source = await createPageTitled('Rapat');
    const created = await write((tx) => api.pages.createLinkedPage(tx, { sourceEntityId: source.entityId, title: 'Rapat' }));
    expect(created.entityId).not.toBe(source.entityId);
  });

  it('createLinkedPage refuses a title that several pages carry, so the author picks one', async () => {
    await createPageTitled('Rapat');
    await createPageTitled('Rapat');
    const source = await createPageTitled('Agenda');
    await expect(
      write((tx) => api.pages.createLinkedPage(tx, { sourceEntityId: source.entityId, title: 'Rapat' })),
    ).rejects.toMatchObject({ code: 'link_target_ambiguous' });
  });

  it('suggestPages puts exact title matches first so they are never cut off by the limit', async () => {
    const exact = await createPageTitled('Rapat', otherSpaceId);
    for (let index = 0; index < 10; index += 1) await createPageTitled(`Rapat mingguan ${index}`);
    const found = await suggest('rapat');
    expect(found).toHaveLength(10);
    expect(found[0]?.entityId).toBe(exact.entityId);
  });

  it('createLinkedPage puts a quick note at the root of the source space', async () => {
    const source = await createPageTitled('Indeks', otherSpaceId);
    const created = await write((tx) =>
      api.pages.createLinkedPage(tx, { sourceEntityId: source.entityId, title: 'Baru' }),
    );
    const view = await read((tx) => api.pages.getPage(tx, created.entityId));
    expect(view).toMatchObject({ title: 'Baru', spaceId: otherSpaceId });
    expect(view.noteType.key).toBe('quick_note');
    expect(created.spaceSlug).toBe(view.spaceSlug);
  });

  it('renaming a page to a pending title resolves links that were waiting for it', async () => {
    const source = await createPageTitled('Indeks');
    await save(source, docWith(wiki(null, 'Freeze rilis')));
    const target = await createPageTitled('');
    await rename(target, 'Freeze rilis');
    expect((await screenOf(source)).linkTargets[0]?.target?.id).toBe(target.entityId);
  });

  it('creating a page whose title is pending resolves links that were waiting for it', async () => {
    const source = await createPageTitled('Indeks');
    await save(source, docWith(wiki(null, 'Retro')));
    const target = await createPageTitled('Retro');
    expect((await screenOf(source)).linkTargets[0]?.target?.id).toBe(target.entityId);
  });

  it('opening a page never writes a version or a link', async () => {
    const source = await createPageTitled('Indeks');
    await save(source, docWith(wiki(null, 'Belum ada')));
    const before = await pageVersionOf(source);
    await screenOf(source);
    expect(await pageVersionOf(source)).toBe(before);
  });

  it('screen counts a view only when asked to', async () => {
    const page = await createPageTitled('Dibuka');
    await screenOf(page, false);
    expect(await viewCountOf(page)).toBe(0);
    await screenOf(page, true);
    expect(await viewCountOf(page)).toBe(1);
  });

  it('saving content without links clears the links the page had', async () => {
    const target = await createPageTitled('Target');
    const source = await createPageTitled('Sumber');
    await save(source, docWith(wiki(target.entityId, 'Target')));
    await save(source, docWith({ type: 'text', text: 'tanpa link' }));
    expect((await screenOf(source)).linkTargets).toEqual([]);
    expect((await screenOf(target)).backlinks).toEqual([]);
  });

  it('suggestPages finds by title or alias, current space first, and escapes LIKE characters', async () => {
    const other = await createPageTitled('Deploy ke production', otherSpaceId);
    const here = await createPageTitled('Deploy staging');
    await save(here, docWith(), { aliases: ['rilis'] });
    await createPageTitled('100% selesai');
    expect((await suggest('deploy')).map((suggestion) => suggestion.entityId)).toEqual([here.entityId, other.entityId]);
    expect((await suggest('rilis')).map((suggestion) => suggestion.entityId)).toEqual([here.entityId]);
    expect((await suggest('0%')).map((suggestion) => suggestion.title)).toEqual(['100% selesai']);
    expect((await suggest('_')).length).toBe(0);
  });

  it('suggestPages ignores accents, trashed pages, archived spaces and the excluded page', async () => {
    const cafe = await createPageTitled('Café harian');
    const trashed = await createPageTitled('Cafe lama');
    await write((tx) => tree.trash(tx, trashed.entityId));
    const archivedSpace = (await uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Arsip', icon: null }))).id;
    await createPageTitled('Cafe arsip', archivedSpace);
    await write((tx) => spaces.archive(tx, archivedSpace));
    expect((await suggest('cafe')).map((suggestion) => suggestion.entityId)).toEqual([cafe.entityId]);
    expect(await suggest('cafe', cafe.entityId)).toEqual([]);
  });

  it('suggestPages with an empty query lists the latest pages, current space first', async () => {
    const other = await createPageTitled('Di tempat lain', otherSpaceId);
    const here = await createPageTitled('Di sini');
    expect((await suggest('')).map((suggestion) => suggestion.entityId)).toEqual([here.entityId, other.entityId]);
  });

  it('createLinkedPage refuses a source that is in trash', async () => {
    const source = await createPageTitled('Indeks');
    await write((tx) => tree.trash(tx, source.entityId));
    await expect(
      write((tx) => api.pages.createLinkedPage(tx, { sourceEntityId: source.entityId, title: 'X' })),
    ).rejects.toMatchObject({ code: 'page_in_trash' });
  });

  it('owner B cannot suggest pages of owner A', async () => {
    await createPageTitled('Rahasia A');
    const spaceB = (await uow.write(scopeB(), (tx) => spaces.create(tx, { name: 'B', icon: null }))).id;
    const found = await uow.read(scopeB(), (tx) =>
      api.pages.suggestPages(tx, { q: 'rahasia', spaceId: spaceB, excludeId: null }),
    );
    expect(found).toEqual([]);
  });
});

describe('duplicatePage', () => {
  const read = <T>(work: (tx: ReadTx) => Promise<T>) => uow.read(scopeA(), work);
  const write = <T>(work: (tx: WriteTx) => Promise<T>) => uow.write(scopeA(), work);
  let defaultSpaceId: string;

  beforeEach(async () => {
    defaultSpaceId = (await makeSpace()).id;
  });

  const createPageTitled = async (title: string, inSpace = defaultSpaceId, parentId: string | null = null) => {
    const noteType = await noteTypeId('quick_note');
    return write((tx) => api.pages.createPage(tx, { spaceId: inSpace, parentId, noteTypeId: noteType, placement: 'last', title }));
  };
  const save = async (page: { entityId: string }, content: JSONContent) => {
    const view = await read((tx) => api.pages.getPage(tx, page.entityId));
    return write((tx) =>
      api.pages.savePage(tx, {
        entityId: page.entityId,
        baseVersion: view.version,
        title: view.title,
        content,
        context: view.context,
        properties: view.properties,
      }),
    );
  };
  const screenOf = (page: { entityId: string }) => write((tx) => api.pages.screen(tx, { entityId: page.entityId, recordView: false }));
  const duplicate = (page: { entityId: string }, rootTitle: string) =>
    write((tx) => api.pages.duplicatePage(tx, { entityId: page.entityId, rootTitle }));
  const register = (page: { entityId: string }, filename: string, text: string) =>
    write(async (tx) =>
      api.attachments.register(tx, {
        pageId: page.entityId,
        uploadId: ids.uuidv7(),
        filename,
        declaredMime: null,
        staged: await storage.stage(
          new ReadableStream({
            start(controller) {
              controller.enqueue(pdfFixture(text));
              controller.close();
            },
          }),
          { maxBytes: 52_428_800 },
        ),
      }),
    );
  const countRows = async (table: string) => {
    const client = new pg.Client({ connectionString: urls.migrator });
    await client.connect();
    try {
      return Number((await client.query(`SELECT count(*) AS n FROM public.${table}`)).rows[0].n);
    } finally {
      await client.end();
    }
  };
  const para = (...children: JSONContent[]): JSONContent => ({ type: 'paragraph', content: children });
  const wiki = (id: string, title: string): JSONContent => ({ type: 'wikiLink', attrs: { entityId: id, title } });
  const docWith = (...blocks: JSONContent[]): JSONContent => ({ type: 'doc', content: blocks });

  it('duplicating a page copies its subtree after the original with links between copies redirected', async () => {
    const root = await createPageTitled('Runbook induk');
    const child = await createPageTitled('Langkah', defaultSpaceId, root.entityId);
    const outside = await createPageTitled('Referensi luar');
    await save(root, docWith(para(wiki(child.entityId, 'Langkah'), wiki(outside.entityId, 'Referensi luar'))));

    const copy = await duplicate(root, 'Runbook induk (salinan)');

    expect(copy.count).toBe(2);
    const roots = (await read((tx) => tree.children(tx, { spaceId: defaultSpaceId, parentId: null }))).map((n) => n.title);
    expect(roots.indexOf('Runbook induk (salinan)')).toBe(roots.indexOf('Runbook induk') + 1);
    const [copiedChild] = await read((tx) => tree.children(tx, { spaceId: defaultSpaceId, parentId: copy.entityId }));
    expect(copiedChild?.title).toBe('Langkah');
    expect(copiedChild?.id).not.toBe(child.entityId);
    const targets = (await screenOf({ entityId: copy.entityId })).linkTargets.map((link) => link.target?.id);
    expect(targets).toEqual([copiedChild?.id, outside.entityId]);
    const original = (await screenOf(root)).linkTargets.map((link) => link.target?.id);
    expect(original).toEqual([child.entityId, outside.entityId]);
  });

  it('a link from a copied page to its parent is redirected to the copied parent', async () => {
    const root = await createPageTitled('Induk');
    const child = await createPageTitled('Anak', defaultSpaceId, root.entityId);
    await save(child, docWith(para(wiki(root.entityId, 'Induk'))));
    const copy = await duplicate(root, 'Induk (salinan)');
    const [copiedChild] = await read((tx) => tree.children(tx, { spaceId: defaultSpaceId, parentId: copy.entityId }));
    const links = (await screenOf({ entityId: copiedChild?.id ?? '' })).linkTargets.map((link) => link.target?.id);
    expect(links).toEqual([copy.entityId]);
  });

  it('a link typed by title follows the copy like a picked one, and one leaving the subtree keeps its target', async () => {
    const root = await createPageTitled('Runbook');
    const child = await createPageTitled('Langkah', defaultSpaceId, root.entityId);
    const outside = await createPageTitled('Kontak');
    const typed = (title: string): JSONContent => ({ type: 'wikiLink', attrs: { entityId: null, title } });
    await save(root, docWith(para(typed('Langkah'), typed('Kontak'))));
    expect((await screenOf(root)).linkTargets.map((link) => link.target?.id)).toEqual([child.entityId, outside.entityId]);

    const copy = await duplicate(root, 'Runbook (salinan)');

    const [copiedChild] = await read((tx) => tree.children(tx, { spaceId: defaultSpaceId, parentId: copy.entityId }));
    const copied = (await screenOf({ entityId: copy.entityId })).linkTargets;
    expect(copied.map((link) => link.target?.id)).toEqual([copiedChild?.id, outside.entityId]);
    expect(copied.some((link) => link.ambiguous)).toBe(false);
    // The resolution is the copy's own from now on, so a later save keeps it.
    await save({ entityId: copy.entityId }, docWith(para(typed('Langkah'))));
    expect((await screenOf({ entityId: copy.entityId })).linkTargets[0]?.target?.id).toBe(copiedChild?.id);
  });

  it('duplicating copies attachments as new entities that share the blob', async () => {
    const root = await createPageTitled('Laporan');
    const { attachment } = await register(root, 'a.pdf', 'Halo');
    await save(root, docWith({ type: 'attachment', attrs: { attachmentId: attachment.id } }));

    const copy = await duplicate(root, 'Laporan (salinan)');

    const copied = (await screenOf({ entityId: copy.entityId })).attachments;
    expect(copied).toHaveLength(1);
    expect(copied[0]?.id).not.toBe(attachment.id);
    expect(copied[0]?.referenced).toBe(true);
    expect(copied[0]?.pageId).toBe(copy.entityId);
    expect(await countRows('blobs')).toBe(1);
    expect(await countRows('kb_attachments')).toBe(2);
    const copiedContent = (await read((tx) => api.pages.getPage(tx, copy.entityId))).content;
    expect(JSON.stringify(copiedContent)).toContain(copied[0]?.id ?? 'x');
    expect(JSON.stringify(copiedContent)).not.toContain(attachment.id);
  });

  it('a file of another page that the content shows is copied onto the copy so it does not depend on that page', async () => {
    const other = await createPageTitled('Sumber file');
    const { attachment } = await register(other, 'g.pdf', 'Gambar');
    const root = await createPageTitled('Laporan');
    await save(root, docWith({ type: 'attachment', attrs: { attachmentId: attachment.id } }));
    const copy = await duplicate(root, 'Laporan (salinan)');
    const [copied] = (await screenOf({ entityId: copy.entityId })).attachments;
    expect(copied?.pageId).toBe(copy.entityId);
    expect(copied?.id).not.toBe(attachment.id);
  });

  it('a page in the subtree that is in trash is not copied', async () => {
    const root = await createPageTitled('Induk');
    await createPageTitled('Hidup', defaultSpaceId, root.entityId);
    const gone = await createPageTitled('Terbuang', defaultSpaceId, root.entityId);
    await write((tx) => tree.trash(tx, gone.entityId));
    const copy = await duplicate(root, 'Induk (salinan)');
    expect(copy.count).toBe(2);
    const titles = (await read((tx) => tree.children(tx, { spaceId: defaultSpaceId, parentId: copy.entityId }))).map((n) => n.title);
    expect(titles).toEqual(['Hidup']);
  });

  it('the copy keeps note type, context, properties and tags but starts without versions', async () => {
    const root = await createPageTitled('Asal');
    const view = await read((tx) => api.pages.getPage(tx, root.entityId));
    await write((tx) =>
      api.pages.savePage(tx, {
        entityId: root.entityId,
        baseVersion: view.version,
        title: 'Asal',
        content: docWith(para({ type: 'text', text: 'isi' })),
        context: { summary: 'Ringkas', whenToUse: 'Saat perlu', source: null, aliases: ['alias'] },
        properties: {},
      }),
    );
    await write((tx) => tags.setForEntity(tx, root.entityId, ['ops', 'db']));
    await write((tx) => api.versions.snapshot(tx, { entityId: root.entityId, reason: 'manual', label: null }));

    const copy = await duplicate(root, 'Asal (salinan)');

    const copied = await read((tx) => api.pages.getPage(tx, copy.entityId));
    expect(copied).toMatchObject({
      title: 'Asal (salinan)',
      version: 1,
      context: { summary: 'Ringkas', whenToUse: 'Saat perlu', source: null, aliases: ['alias'] },
    });
    expect(copied.noteType.id).toBe(view.noteType.id);
    expect(copied.tags.map((tag) => tag.name).sort()).toEqual(['db', 'ops']);
    expect(copied.content).toEqual(docWith(para({ type: 'text', text: 'isi' })));
    expect((await read((tx) => api.versions.list(tx, { entityId: copy.entityId, before: null }))).items).toEqual([]);
  });

  it('saving the copy as it is changes nothing, so its stored hash matches its state', async () => {
    const root = await createPageTitled('Asal');
    await save(root, docWith(para({ type: 'text', text: 'isi' })));
    const copy = await duplicate(root, 'Asal (salinan)');
    const view = await read((tx) => api.pages.getPage(tx, copy.entityId));
    const result = await write((tx) =>
      api.pages.savePage(tx, {
        entityId: copy.entityId,
        baseVersion: view.version,
        title: view.title,
        content: view.content,
        context: view.context,
        properties: view.properties,
      }),
    );
    expect(result.status).toBe('unchanged');
  });

  it('duplicating a page in trash fails with page_in_trash and a missing page with page_not_found', async () => {
    const root = await createPageTitled('Lama');
    await write((tx) => tree.trash(tx, root.entityId));
    await expect(duplicate(root, 'Lama (salinan)')).rejects.toMatchObject({ code: 'page_in_trash' });
    await expect(duplicate({ entityId: ids.uuidv7() }, 'x')).rejects.toMatchObject({ code: 'page_not_found' });
  });
});

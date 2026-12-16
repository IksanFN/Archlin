import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import {
  PLATFORM_EVENTS,
  createBlobService,
  createEventPublisher,
  createLinkService,
  createReviewScheduleService,
  createSearchIndexer,
  createSpaceService,
  createTagService,
  createTreeService,
  platformHandlers,
} from '@archlin/platform/server';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createInMemoryStorage, FakeClock } from '@archlin/testing/fakes';
import { fixtureMigrations } from '@archlin/testing/fixture-module';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { knowledgeMigrations } from '../migrations';
import type { SavePageInput } from '../shared/inputs';
import { createKnowledgeApi } from './api';
import { createKnowledgeModule } from './module';
import type { KnowledgeDatabase } from './schema';
import { seedSystemNoteTypes } from './seed';

// 07:00 on Thursday 12 November 2026 in Jakarta.
const NOW = new Date('2026-11-12T00:00:00.000Z');

const clock = new FakeClock(NOW);
const registry = buildRegistry([createKnowledgeModule({ ids: systemIds })], PLATFORM_EVENTS, platformHandlers({ clock }));
const search = createSearchIndexer({ registry, clock });
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const tags = createTagService({ tree, ids: systemIds, clock });
const links = createLinkService({ registry, ids: systemIds, clock });
const blobs = createBlobService({ registry, files: createInMemoryStorage(clock), clock });
const schedules = createReviewScheduleService({ clock, ids: systemIds });
const api = createKnowledgeApi({ tree, tags, links, blobs, publisher, clock, ids: systemIds, search, schedules });

let urls: TestDbUrls;
let ownerA: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let spaceId: string;
const types = new Map<string, string>();

const scopeA = () => issueOwnerScope(ownerA);

const asMigrator = async <T>(work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

const typeId = (key: string): string => {
  const id = types.get(key);
  if (!id) throw new Error(`missing note type ${key}`);
  return id;
};

const createPage = async (type: string, parentId: string | null = null): Promise<string> =>
  (
    await uow.write(scopeA(), (tx) =>
      api.pages.createPage(tx, { spaceId, parentId, noteTypeId: typeId(type), placement: 'last', title: type }),
    )
  ).entityId;

const view = (entityId: string) => uow.read(scopeA(), (tx) => api.pages.getPage(tx, entityId));

const save = async (entityId: string, patch: Partial<Pick<SavePageInput, 'title' | 'properties'>>) => {
  const page = await view(entityId);
  return uow.write(scopeA(), (tx) =>
    api.pages.savePage(tx, {
      entityId,
      baseVersion: page.version,
      title: patch.title ?? page.title,
      content: page.content as SavePageInput['content'],
      context: page.context,
      properties: patch.properties ?? page.properties,
    }),
  );
};

const changeType = async (entityId: string, type: string) => {
  const { version } = await view(entityId);
  await uow.write(scopeA(), (tx) =>
    api.pages.changeNoteType(tx, { entityId, baseVersion: version, noteTypeId: typeId(type) }),
  );
};

const schedulesOf = (entityId: string) => uow.read(scopeA(), (tx) => schedules.forEntity(tx, entityId));

const fieldReminder = async (entityId: string) =>
  (await schedulesOf(entityId)).find((schedule) => schedule.origin === 'field:valid_until');

const markFieldRemindersDone = () =>
  asMigrator((client) =>
    client.query(`UPDATE public.review_schedules SET status = 'done' WHERE origin LIKE 'field:%'`),
  );

beforeAll(async () => {
  let ownerB: string;
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations, knowledgeMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'page-schedules-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
  for (const owner of [ownerA, ownerB]) {
    await uow.write(issueOwnerScope(owner), (tx) =>
      seedSystemNoteTypes(sqlFor<KnowledgeDatabase>(tx), owner, systemIds, NOW),
    );
  }
  const rows = await uow.read(scopeA(), (tx) =>
    sqlFor<KnowledgeDatabase>(tx).selectFrom('kb_note_types').select(['id', 'key']).execute(),
  );
  for (const row of rows) types.set(row.key, row.id);
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  clock.set(NOW);
  await asMigrator(async (client) => {
    await client.query('DELETE FROM public.entities');
    await client.query('DELETE FROM public.spaces');
  });
  spaceId = (await uow.write(scopeA(), (tx) => spaces.create(tx, { name: 'Basis', icon: null }))).id;
});

describe('page schedules', () => {
  it('a Runbook page gets a spaced schedule when created and a Quick Note gets none', async () => {
    expect(await schedulesOf(await createPage('runbook'))).toMatchObject([
      { origin: 'manual', mode: 'spaced', step: 0, dueOn: '2026-11-13' },
    ]);
    expect(await schedulesOf(await createPage('quick_note'))).toEqual([]);
  });

  it('changing a page to Info Bisnis adds its default and a reminder for a filled valid_until', async () => {
    const page = await createPage('quick_note');
    // A value left over from an earlier type, which the page still carries.
    await asMigrator((client) =>
      client.query(`UPDATE public.kb_pages SET properties = '{"valid_until":"2026-12-31"}' WHERE entity_id = $1`, [page]),
    );
    await changeType(page, 'business_info');
    expect(await schedulesOf(page)).toMatchObject([
      { origin: 'manual', mode: 'spaced', dueOn: '2026-11-13' },
      { origin: 'field:valid_until', mode: 'once', dueOn: '2026-12-24' },
    ]);
  });

  it('an autosave that keeps the date keeps a done field reminder done', async () => {
    const page = await createPage('business_info');
    await save(page, { properties: { valid_until: '2026-12-31' } });
    expect(await fieldReminder(page)).toMatchObject({ status: 'active', dueOn: '2026-12-24' });
    await markFieldRemindersDone();
    await save(page, { title: 'Kontrak sewa' });
    await save(page, { properties: { valid_until: '2026-12-31', parties: 'Pemilik gedung' } });
    expect(await fieldReminder(page)).toMatchObject({ status: 'done', dueOn: '2026-12-24' });
  });

  it('changing the date reactivates the reminder at the new due date', async () => {
    const page = await createPage('business_info');
    await save(page, { properties: { valid_until: '2026-12-31' } });
    await markFieldRemindersDone();
    await save(page, { properties: { valid_until: '2027-01-31' } });
    expect(await fieldReminder(page)).toMatchObject({ status: 'active', dueOn: '2027-01-24' });
  });

  it('emptying the date removes its reminder', async () => {
    const page = await createPage('business_info');
    await save(page, { properties: { valid_until: '2026-12-31' } });
    expect(await fieldReminder(page)).toBeDefined();
    await save(page, { properties: { valid_until: '' } });
    expect(await fieldReminder(page)).toBeUndefined();
  });

  it('a type change removes reminders of fields the new type does not define', async () => {
    const page = await createPage('business_info');
    await save(page, { properties: { valid_until: '2026-12-31' } });
    expect(await fieldReminder(page)).toBeDefined();
    await changeType(page, 'reference');
    expect(await fieldReminder(page)).toBeUndefined();
  });

  it('restoring a version with another date moves the reminder', async () => {
    const page = await createPage('business_info');
    await save(page, { properties: { valid_until: '2026-12-31' } });
    const kept = await uow.write(scopeA(), (tx) =>
      api.versions.snapshot(tx, { entityId: page, reason: 'manual', label: 'tahun ini' }),
    );
    await save(page, { properties: { valid_until: '2027-03-31' } });
    expect(await fieldReminder(page)).toMatchObject({ dueOn: '2027-03-24' });
    if (kept.versionId === null) throw new Error('no version was kept');
    const versionId = kept.versionId;
    const { version } = await view(page);
    await uow.write(scopeA(), (tx) => api.versions.restore(tx, { entityId: page, versionId, baseVersion: version }));
    expect(await fieldReminder(page)).toMatchObject({ dueOn: '2026-12-24' });
  });

  it('a duplicated subtree carries the type default and field reminder of each copy', async () => {
    const root = await createPage('business_info');
    await save(root, { properties: { valid_until: '2026-12-31' } });
    await createPage('runbook', root);
    await markFieldRemindersDone();

    const copy = await uow.write(scopeA(), (tx) =>
      api.pages.duplicatePage(tx, { entityId: root, rootTitle: 'Salinan' }),
    );

    expect(await schedulesOf(copy.entityId)).toMatchObject([
      { origin: 'manual', mode: 'spaced' },
      { origin: 'field:valid_until', status: 'active', dueOn: '2026-12-24' },
    ]);
    const children = await uow.read(scopeA(), (tx) => tree.children(tx, { spaceId, parentId: copy.entityId }));
    expect(children).toHaveLength(1);
    expect(await schedulesOf(children[0]?.id ?? '')).toMatchObject([{ origin: 'manual', mode: 'spaced' }]);
  });

  it('the manual choice Tidak survives later saves', async () => {
    const page = await createPage('business_info');
    await uow.write(scopeA(), (tx) => schedules.setReminder(tx, { entityId: page, choice: 'none' }));
    await save(page, { properties: { valid_until: '2026-12-31' } });
    expect((await schedulesOf(page)).map((schedule) => schedule.origin)).toEqual(['field:valid_until']);
  });
});

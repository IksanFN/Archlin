import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createEventPublisher,
  createSpaceService,
  createTagService,
  createTreeService,
  PLATFORM_EVENTS,
} from '..';
import type { SearchDatabase, SearchDocumentsTable } from '..';
import { platformHandlers } from './index-handlers';
import { createSearchIndexer } from './indexer';
import { KEYWORD_BODY_MAX_CHARS } from './text-bounds';

const ITEM = 'fixture.item';
const PART = 'fixture.part';
const NOW = new Date('2026-11-26T08:00:00.000Z');
const SOH = String.fromCharCode(1);
const STX = String.fromCharCode(2);

const clock = new FakeClock(NOW);
// The module's own explicit calls keep a fixture item current; the handler registry adds the platform's.
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS, platformHandlers({ clock }));
const bareRegistry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({
  registry,
  publisher: createEventPublisher({ registry, ids: systemIds, clock }),
  clock,
  ids: systemIds,
});
const bareTree = createTreeService({
  registry: bareRegistry,
  publisher: createEventPublisher({ registry: bareRegistry, ids: systemIds, clock }),
  clock,
  ids: systemIds,
});
const tags = createTagService({ tree, ids: systemIds, clock });
const indexer = createSearchIndexer({ registry, clock });

type DocRow = Selectable<SearchDocumentsTable>;

describe('search indexer', () => {
  let urls: TestDbUrls;
  let ownerA: string;
  let db: ReturnType<typeof createDatabase>;
  let uow: ReturnType<typeof createOwnerUnitOfWork>;
  let spaceId: string;

  const scope = () => issueOwnerScope(ownerA);

  beforeAll(async () => {
    ({ urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
    db = createDatabase({ connectionString: urls.app, applicationName: 'search-indexer-test', max: 4 });
    uow = createOwnerUnitOfWork(db);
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
    spaceId = (await uow.write(scope(), (tx) => spaces.create(tx, { name: 'Uji', icon: null }))).id;
  });

  const write = <T>(fn: (tx: WriteTx) => Promise<T>): Promise<T> => uow.write(scope(), fn);

  const createItem = (title: string, texts: { aliases?: string[]; body?: string } = {}) =>
    write(async (tx) => {
      const node = await bareTree.create(tx, { kind: ITEM, spaceId, parentId: null, title, icon: null, placement: 'last' });
      await sql`insert into public.fixture_item_texts (owner_id, entity_id, aliases, body)
                values (${ownerA}, ${node.id}, ${texts.aliases ?? []}::text[], ${texts.body ?? ''})`.execute(sqlFor(tx));
      await indexer.index(tx, node.id);
      return node.id;
    });

  const updateItemBody = (id: string, body: string) =>
    write(async (tx) => {
      await sql`update public.fixture_item_texts set body = ${body} where entity_id = ${id}`.execute(sqlFor(tx));
      await tree.touch(tx, id, ['body']);
    });

  const readDoc = (id: string): Promise<DocRow> =>
    uow.read(scope(), async (tx) => {
      const row = await sqlFor<SearchDatabase>(tx)
        .selectFrom('search_documents')
        .selectAll()
        .where('entity_id', '=', id)
        .executeTakeFirst();
      if (row === undefined) throw new Error(`no search document for ${id}`);
      return row;
    });

  const docCount = (id: string): Promise<number> =>
    uow.read(scope(), async (tx) => {
      const rows = await sqlFor<SearchDatabase>(tx)
        .selectFrom('search_documents')
        .select('entity_id')
        .where('entity_id', '=', id)
        .execute();
      return rows.length;
    });

  const keywordHit = (id: string, word: string): Promise<boolean> =>
    uow.read(scope(), async (tx) => {
      const { rows } = await sql<{ hit: boolean }>`
        select tsv @@ to_tsquery('simple', ${word}) as hit from public.search_documents where entity_id = ${id}`.execute(sqlFor(tx));
      return rows[0]?.hit ?? false;
    });

  it('creating an item through the tree writes a title-only document in the same transaction', async () => {
    const id = await write(async (tx) => {
      const node = await tree.create(tx, { kind: ITEM, spaceId, parentId: null, title: 'Baru', icon: null, placement: 'last' });
      return node.id;
    });
    expect(await readDoc(id)).toMatchObject({ kind: ITEM, title: 'Baru', body_text: '', embed_seq: '1', embedded_seq: '0' });
  });

  it('rolls the document back together with a failed creation', async () => {
    let id = '';
    await expect(
      write(async (tx) => {
        const node = await tree.create(tx, { kind: ITEM, spaceId, parentId: null, title: 'Batal', icon: null, placement: 'last' });
        id = node.id;
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await docCount(id)).toBe(0);
  });

  it('indexing a fixture item keeps its title, aliases and body searchable', async () => {
    const id = await createItem('Rotasi sertifikat', { aliases: ['renew ssl'], body: 'langkah pasang' });
    expect(await readDoc(id)).toMatchObject({
      title: 'Rotasi sertifikat',
      aliases_text: 'renew ssl',
      body_text: 'langkah pasang',
      embed_seq: '1',
      keyword_stale: false,
    });
    expect(await keywordHit(id, 'ssl')).toBe(true);
  });

  it('an update through the tree refreshes the document', async () => {
    const id = await createItem('Lama', { body: 'x' });
    await updateItemBody(id, 'isi baru');
    await write((tx) => tree.setTitle(tx, id, 'Judul baru'));
    expect(await readDoc(id)).toMatchObject({ title: 'Judul baru', body_text: 'isi baru' });
  });

  it('a change that keeps the text leaves embed_seq alone and a text change bumps it and resets the retry state', async () => {
    const id = await createItem('A', { body: 'x' });
    await write((tx) => tags.setForEntity(tx, id, ['infra']));
    expect(await readDoc(id)).toMatchObject({ embed_seq: '1', facets: { noteTypeId: null, tagIds: [expect.any(String)] } });

    await write(async (tx) => {
      await sql`update public.search_documents set embed_attempts = 3, embed_error = 'provider_failed' where entity_id = ${id}`.execute(sqlFor(tx));
    });
    clock.set(new Date(NOW.getTime() + 60_000));
    await updateItemBody(id, 'y');
    const after = await readDoc(id);
    expect(after).toMatchObject({ embed_seq: '2', embed_attempts: 0, embed_error: null });
    expect(after.embed_requested_at).toEqual(new Date(NOW.getTime() + 60_000));
  });

  it('indexing an unchanged item writes nothing', async () => {
    const id = await createItem('Sama', { body: 'x' });
    const before = await readDoc(id);
    clock.set(new Date(NOW.getTime() + 120_000));
    expect(await write((tx) => indexer.index(tx, id))).toBe('unchanged');
    expect((await readDoc(id)).indexed_at).toEqual(before.indexed_at);
  });

  it('reports indexed for a new document and clears keyword_stale on the next index', async () => {
    const id = await write(async (tx) => {
      const node = await bareTree.create(tx, { kind: ITEM, spaceId, parentId: null, title: 'Baru', icon: null, placement: 'last' });
      return node.id;
    });
    expect(await docCount(id)).toBe(0);
    expect(await write((tx) => indexer.index(tx, id))).toBe('indexed');
    await write((tx) => indexer.markStale(tx, [id]));
    expect(await write((tx) => indexer.index(tx, id))).toBe('indexed');
    expect((await readDoc(id)).keyword_stale).toBe(false);
  });

  it('a page of 300k unique tokens saves and keeps its first 200k chars keyword searchable', async () => {
    // Tokens `t<i>` are unique by construction (hashed tokens collide at this count), about 7 chars each.
    const words = Array.from({ length: 42_858 }, (_, i) => `t${i}`);
    const id = await createItem('Log', { body: words.join(' ') });
    expect((await readDoc(id)).body_truncated).toBe(true);
    expect(await keywordHit(id, 't10')).toBe(true);
    expect(await keywordHit(id, 't42000')).toBe(false);
  });

  it('a change after the keyword cut still asks for a new embedding', async () => {
    const base = 'ab '.repeat(Math.ceil(KEYWORD_BODY_MAX_CHARS / 3) + 10);
    const id = await createItem('Panjang', { body: `${base}y` });
    expect(await readDoc(id)).toMatchObject({ embed_seq: '1', body_truncated: true });
    await updateItemBody(id, `${base}z`);
    expect((await readDoc(id)).embed_seq).toBe('2');
  });

  it('stores text that carries control characters', async () => {
    const id = await createItem(`Kontrol${SOH}`, { aliases: [`a${SOH}b`], body: `isi${SOH} dengan${STX} kontrol` });
    expect(await readDoc(id)).toMatchObject({ title: 'Kontrol', aliases_text: 'ab', body_text: 'isi dengan kontrol' });
  });

  it('a trashed item keeps its document and purge removes it', async () => {
    const id = await createItem('Sementara', { body: 'x' });
    await write((tx) => tree.trash(tx, id));
    expect(await docCount(id)).toBe(1);
    await write((tx) => tree.purge(tx, id));
    expect(await docCount(id)).toBe(0);
  });

  it('removes the document of an entity that no longer exists', async () => {
    expect(await write((tx) => indexer.index(tx, crypto.randomUUID()))).toBe('removed');
  });

  it('a kind without provider is not indexed', async () => {
    const itemId = await createItem('Induk');
    const partId = await write(async (tx) => {
      const node = await bareTree.create(tx, { kind: PART, spaceId, parentId: itemId, title: 'Bagian', icon: null, placement: 'last' });
      return node.id;
    });
    expect(await write((tx) => indexer.index(tx, partId))).toBe('not_searchable');
    expect(await docCount(partId)).toBe(0);
  });

  it('markStale and requestReindexAll flag rows and bump embed_seq for reindex all', async () => {
    const first = await createItem('Satu', { body: 'a' });
    const second = await createItem('Dua', { body: 'b' });
    expect(await write((tx) => indexer.markStale(tx, [first, crypto.randomUUID()]))).toBe(1);
    expect(await write((tx) => indexer.markStale(tx, []))).toBe(0);
    expect(await readDoc(first)).toMatchObject({ keyword_stale: true, embed_seq: '1' });
    expect(await readDoc(second)).toMatchObject({ keyword_stale: false });

    await write(async (tx) => {
      await sql`update public.search_documents set embed_attempts = 4, embed_error = 'provider_failed'`.execute(sqlFor(tx));
    });
    clock.set(new Date(NOW.getTime() + 300_000));
    expect(await write((tx) => indexer.requestReindexAll(tx))).toBe(2);
    for (const id of [first, second]) {
      const row = await readDoc(id);
      expect(row).toMatchObject({ keyword_stale: true, embed_seq: '2', embed_attempts: 0, embed_error: null });
      expect(row.embed_requested_at).toEqual(new Date(NOW.getTime() + 300_000));
    }
  });
});

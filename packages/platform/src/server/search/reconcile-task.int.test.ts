import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { KindLookup, WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createFakeEmbeddingProvider, FakeClock, noopLogger } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEventPublisher, createSpaceService, createTreeService, PLATFORM_EVENTS } from '..';
import type { SearchDatabase, SearchDocumentsTable } from '..';
import { createDisabledEmbeddingProvider } from './embedding';
import { platformHandlers } from './index-handlers';
import { createSearchIndexer } from './indexer';
import { createSearchReconcileTask, RECONCILE_BATCH } from './reconcile-task';

const ITEM = 'fixture.item';
const NOW = new Date('2026-11-26T08:00:00.000Z');

const clock = new FakeClock(NOW);
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS, platformHandlers({ clock }));
const bareRegistry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const bareTree = createTreeService({
  registry: bareRegistry,
  publisher: createEventPublisher({ registry: bareRegistry, ids: systemIds, clock }),
  clock,
  ids: systemIds,
});
const indexer = createSearchIndexer({ registry, clock });

type DocRow = Selectable<SearchDocumentsTable>;

describe('search reconcile task', () => {
  let urls: TestDbUrls;
  let ownerA: string;
  let db: ReturnType<typeof createDatabase>;
  let uow: ReturnType<typeof createOwnerUnitOfWork>;
  let spaceId: string;
  let signal: AbortSignal;
  let provider: ReturnType<typeof createFakeEmbeddingProvider>;
  let task: ReturnType<typeof createSearchReconcileTask>;

  const scope = () => issueOwnerScope(ownerA);
  const write = <T>(fn: (tx: WriteTx) => Promise<T>): Promise<T> => uow.write(scope(), fn);

  beforeAll(async () => {
    ({ urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
    db = createDatabase({ connectionString: urls.app, applicationName: 'search-reconcile-test', max: 4 });
    uow = createOwnerUnitOfWork(db);
    signal = new AbortController().signal;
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
    provider = createFakeEmbeddingProvider();
    task = createSearchReconcileTask({ uow, registry, indexer, provider, clock, logger: noopLogger });
    spaceId = (await write((tx) => spaces.create(tx, { name: 'Uji', icon: null }))).id;
  });

  const createItem = (title: string, body = '') =>
    write(async (tx) => {
      const node = await bareTree.create(tx, { kind: ITEM, spaceId, parentId: null, title, icon: null, placement: 'last' });
      await sql`insert into public.fixture_item_texts (owner_id, entity_id, aliases, body)
                values (${ownerA}, ${node.id}, '{}'::text[], ${body})`.execute(sqlFor(tx));
      await indexer.index(tx, node.id);
      return node.id;
    });

  const findDoc = (id: string): Promise<DocRow | undefined> =>
    uow.read(scope(), (tx) =>
      sqlFor<SearchDatabase>(tx).selectFrom('search_documents').selectAll().where('entity_id', '=', id).executeTakeFirst(),
    );

  const readDoc = async (id: string): Promise<DocRow> => {
    const row = await findDoc(id);
    if (row === undefined) throw new Error(`no search document for ${id}`);
    return row;
  };

  const exec = (statement: ReturnType<typeof sql>) =>
    write(async (tx) => {
      await statement.execute(sqlFor(tx));
    });

  it('indexes searchable entities that have no document', async () => {
    const id = await createItem('Hilang', 'isi');
    await exec(sql`delete from search_documents where entity_id = ${id}`);
    expect(await findDoc(id)).toBeUndefined();
    await task.run(scope(), signal);
    expect(await readDoc(id)).toMatchObject({ title: 'Hilang', body_text: 'isi', embed_seq: '1' });
  });

  it('does not index trashed entities that have no document', async () => {
    const id = await createItem('Sampah');
    await exec(sql`delete from search_documents where entity_id = ${id}`);
    await exec(sql`update entities set deleted_at = ${NOW}, deleted_root_id = id where id = ${id}`);
    await task.run(scope(), signal);
    expect(await findDoc(id)).toBeUndefined();
  });

  it('rebuilds stale documents', async () => {
    const id = await createItem('Basi', 'lama');
    await write((tx) => indexer.markStale(tx, [id]));
    await exec(sql`update public.fixture_item_texts set body = 'baru' where entity_id = ${id}`);
    await task.run(scope(), signal);
    expect(await readDoc(id)).toMatchObject({ body_text: 'baru', keyword_stale: false, embed_seq: '2' });
  });

  it('queues documents embedded by another model again', async () => {
    const id = await createItem('Lama', 'isi');
    await exec(sql`update search_documents set embedded_seq = embed_seq, embed_generation = 'old@x/q8/c1' where entity_id = ${id}`);
    clock.advance(60_000);
    await task.run(scope(), signal);
    const row = await readDoc(id);
    expect(row).toMatchObject({ embed_seq: '2', embedded_seq: '1' });
    expect(row.embed_requested_at).toEqual(clock.now());
  });

  it('leaves documents of the active generation alone', async () => {
    const id = await createItem('Baru', 'isi');
    await exec(sql`update search_documents set embedded_seq = embed_seq, embed_generation = 'fake@1/fp32/c1' where entity_id = ${id}`);
    const before = await readDoc(id);
    await task.run(scope(), signal);
    await task.run(scope(), signal);
    expect(await readDoc(id)).toEqual(before);
  });

  it('does not queue a re-embedding when no model is configured', async () => {
    const id = await createItem('Mati', 'isi');
    await exec(sql`update search_documents set embedded_seq = embed_seq, embed_generation = 'old@x/q8/c1' where entity_id = ${id}`);
    const off = createSearchReconcileTask({
      uow,
      registry,
      indexer,
      provider: createDisabledEmbeddingProvider(384),
      clock,
      logger: noopLogger,
    });
    await off.run(scope(), signal);
    expect(await readDoc(id)).toMatchObject({ embed_seq: '1' });
  });

  it('entities their provider cannot map do not starve the missing scan', async () => {
    const itemProvider = registry.searchProviderFor(ITEM);
    if (itemProvider === undefined) throw new Error('fixture.item must be searchable');
    // These ids sort first and stay without a document on every pass, like a page whose module row is gone.
    const unmappable = new Set<string>();
    await write(async (tx) => {
      for (let i = 0; i < RECONCILE_BATCH; i += 1) {
        const node = await bareTree.create(tx, { kind: ITEM, spaceId, parentId: null, title: `Rusak ${i}`, icon: null, placement: 'last' });
        unmappable.add(node.id);
      }
    });
    const broken: KindLookup = {
      entityKind: (kind) => registry.entityKind(kind),
      treeableKinds: registry.treeableKinds,
      searchableKinds: registry.searchableKinds,
      searchProviderFor: (kind) =>
        kind !== ITEM
          ? registry.searchProviderFor(kind)
          : {
              toSearchDocument: (entityId, tx) => (unmappable.has(entityId) ? Promise.resolve(null) : itemProvider.toSearchDocument(entityId, tx)),
              toChunkSource: (entityId, tx) => (unmappable.has(entityId) ? Promise.resolve(null) : itemProvider.toChunkSource(entityId, tx)),
            },
    };
    const scan = createSearchReconcileTask({
      uow,
      registry: broken,
      indexer: createSearchIndexer({ registry: broken, clock }),
      provider,
      clock,
      logger: noopLogger,
    });
    const id = await createItem('Terakhir', 'isi');
    await exec(sql`delete from search_documents where entity_id = ${id}`);
    await scan.run(scope(), signal);
    expect(await findDoc(id)).toBeUndefined();
    await scan.run(scope(), signal);
    expect(await readDoc(id)).toMatchObject({ title: 'Terakhir', body_text: 'isi' });
  });
});

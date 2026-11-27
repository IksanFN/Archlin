import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { KindLookup, SearchProvider, WriteTx } from '@archlin/kernel';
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
import {
  createSearchEmbeddingTask,
  EMBED_BATCH,
  EMBED_DEBOUNCE_MS,
  EMBED_LEASE_MS,
  EMBED_MAX_ATTEMPTS,
  EMBED_ROUND_SIZE,
} from './embedding-task';
import { platformHandlers } from './index-handlers';
import { createSearchIndexer } from './indexer';

const ITEM = 'fixture.item';
const NOW = new Date('2026-11-26T08:00:00.000Z');
const GENERATION = 'fake@1/fp32/c1';

const clock = new FakeClock(NOW);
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
const indexer = createSearchIndexer({ registry, clock });

const itemProvider = registry.searchProviderFor(ITEM);
if (itemProvider === undefined) throw new Error('fixture.item must be searchable');

const withItemProvider = (searchProvider: SearchProvider): KindLookup => ({
  entityKind: (kind) => registry.entityKind(kind),
  treeableKinds: registry.treeableKinds,
  searchableKinds: registry.searchableKinds,
  searchProviderFor: (kind) => (kind === ITEM ? searchProvider : registry.searchProviderFor(kind)),
});

type DocRow = Selectable<SearchDocumentsTable>;

interface ChunkRow {
  model_key: string;
  chunk_index: number;
  text: string;
}

describe('search embedding task', () => {
  let urls: TestDbUrls;
  let ownerA: string;
  let db: ReturnType<typeof createDatabase>;
  let uow: ReturnType<typeof createOwnerUnitOfWork>;
  let spaceId: string;
  let signal: AbortSignal;
  let provider: ReturnType<typeof createFakeEmbeddingProvider>;
  let task: ReturnType<typeof createSearchEmbeddingTask>;

  const scope = () => issueOwnerScope(ownerA);
  const write = <T>(fn: (tx: WriteTx) => Promise<T>): Promise<T> => uow.write(scope(), fn);

  beforeAll(async () => {
    ({ urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
    db = createDatabase({ connectionString: urls.app, applicationName: 'search-embedding-test', max: 4 });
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
    task = createSearchEmbeddingTask({ uow, registry, indexer, provider, clock, logger: noopLogger });
    spaceId = (await write((tx) => spaces.create(tx, { name: 'Uji', icon: null }))).id;
  });

  // Items go through a tree without platform handlers and are indexed by hand, so a new item sits at embed_seq 1.
  const createItem = (title: string, texts: { body?: string } = {}) =>
    write(async (tx) => {
      const node = await bareTree.create(tx, { kind: ITEM, spaceId, parentId: null, title, icon: null, placement: 'last' });
      await sql`insert into public.fixture_item_texts (owner_id, entity_id, aliases, body)
                values (${ownerA}, ${node.id}, '{}'::text[], ${texts.body ?? ''})`.execute(sqlFor(tx));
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
      const row = await sqlFor<SearchDatabase>(tx).selectFrom('search_documents').selectAll().where('entity_id', '=', id).executeTakeFirst();
      if (row === undefined) throw new Error(`no search document for ${id}`);
      return row;
    });

  const docExists = (id: string): Promise<boolean> =>
    uow.read(scope(), async (tx) => {
      const rows = await sqlFor<SearchDatabase>(tx).selectFrom('search_documents').select('entity_id').where('entity_id', '=', id).execute();
      return rows.length > 0;
    });

  const chunks = (id: string): Promise<ChunkRow[]> =>
    uow.read(scope(), async (tx) => {
      const { rows } = await sql<ChunkRow>`
        select model_key, chunk_index, text from search_chunks where entity_id = ${id} order by chunk_index`.execute(sqlFor(tx));
      return rows;
    });

  const chunkTexts = async (id: string): Promise<string[]> => (await chunks(id)).map((row) => row.text);

  const tick = (ms = EMBED_DEBOUNCE_MS) => clock.advance(ms);

  it('a saved item is embedded after the debounce and its chunks carry the active generation', async () => {
    const id = await createItem('Rollback', { body: 'langkah pulih' });
    await task.run(scope(), signal);
    expect(await chunks(id)).toHaveLength(0);
    tick();
    await task.run(scope(), signal);
    expect(await chunks(id)).toEqual([
      expect.objectContaining({ model_key: GENERATION, chunk_index: 0 }),
      expect.objectContaining({ model_key: GENERATION, chunk_index: 1 }),
    ]);
    expect(await readDoc(id)).toMatchObject({
      embedded_seq: '1',
      embed_generation: GENERATION,
      embed_lease_until: null,
      embed_attempts: 0,
      embed_error: null,
    });
  });

  it('stores a vector of the model dimensions for every chunk', async () => {
    const id = await createItem('Rollback', { body: 'langkah pulih' });
    tick();
    await task.run(scope(), signal);
    const dims = await uow.read(scope(), async (tx) => {
      const { rows } = await sql<{ dims: number }>`select vector_dims(embedding) as dims from search_chunks where entity_id = ${id}`.execute(
        sqlFor(tx),
      );
      return rows.map((row) => row.dims);
    });
    expect(dims).toEqual([provider.dimensions, provider.dimensions]);
  });

  it('two saves inside the debounce are embedded once', async () => {
    const id = await createItem('A', { body: 'x' });
    await updateItemBody(id, 'y');
    tick();
    await task.run(scope(), signal);
    expect(provider.calls.passages).toBe(2);
    expect(await chunkTexts(id)).toEqual(['', 'y']);
  });

  it('a result computed for an older revision is dropped and the newer revision is embedded next', async () => {
    const id = await createItem('A', { body: 'lama' });
    tick();
    provider.setBeforeEmbed(async () => {
      provider.setBeforeEmbed(null);
      await updateItemBody(id, 'baru');
    });
    await task.run(scope(), signal);
    expect(await chunkTexts(id)).toEqual([]);
    expect(await readDoc(id)).toMatchObject({ embedded_seq: '0', embed_lease_until: null, embed_seq: '2' });
    tick();
    await task.run(scope(), signal);
    expect((await chunkTexts(id)).join(' ')).toContain('baru');
    expect(await readDoc(id)).toMatchObject({ embedded_seq: '2', embed_lease_until: null });
  });

  it('unchanged chunk inputs reuse their stored vectors', async () => {
    const id = await createItem('A', { body: 'satu\ndua' });
    tick();
    await task.run(scope(), signal);
    const before = provider.calls.passages;
    await write((tx) => indexer.requestReindexAll(tx));
    tick();
    await task.run(scope(), signal);
    expect(provider.calls.passages).toBe(before);
    expect(await readDoc(id)).toMatchObject({ embedded_seq: '2' });
    expect(await chunks(id)).toHaveLength(2);
  });

  it('a body edit embeds only the chunks whose input changed', async () => {
    const id = await createItem('A', { body: 'lama' });
    tick();
    await task.run(scope(), signal);
    const before = provider.calls.passages;
    await updateItemBody(id, 'baru');
    tick();
    await task.run(scope(), signal);
    expect(provider.calls.passages).toBe(before + 1);
    expect(await chunkTexts(id)).toEqual(['', 'baru']);
  });

  it('sends at most EMBED_BATCH inputs per provider call', async () => {
    const paragraphs = Array.from({ length: 6 }, (_, p) => Array.from({ length: 300 }, (_, w) => `k${p}x${w}`).join(' '));
    const id = await createItem('Panjang', { body: paragraphs.join('\n') });
    let calls = 0;
    provider.setBeforeEmbed(async () => {
      calls += 1;
    });
    tick();
    await task.run(scope(), signal);
    const stored = await chunks(id);
    expect(stored.length).toBeGreaterThan(EMBED_BATCH);
    expect(calls).toBe(Math.ceil(stored.length / EMBED_BATCH));
  });

  it('a trashed item waits and is embedded after restore', async () => {
    const id = await createItem('Sampah', { body: 'isi' });
    await write((tx) => tree.trash(tx, id));
    tick();
    await task.run(scope(), signal);
    expect(await chunks(id)).toHaveLength(0);
    expect(await readDoc(id)).toMatchObject({ embed_attempts: 0, embed_lease_until: null });
    await write((tx) => tree.restore(tx, id));
    await task.run(scope(), signal);
    expect(await chunks(id)).toHaveLength(2);
  });

  it('a provider that is not ready leaves pending documents untouched', async () => {
    provider.setStatus('loading');
    const id = await createItem('A', { body: 'x' });
    tick();
    await task.run(scope(), signal);
    expect(await readDoc(id)).toMatchObject({ embed_attempts: 0, embed_lease_until: null, embedded_seq: '0' });
  });

  it('a failing provider stops after five attempts with provider_failed', async () => {
    const id = await createItem('A', { body: 'x' });
    provider.setBeforeEmbed(async () => {
      throw new Error('inference blew up');
    });
    tick();
    for (let attempt = 1; attempt <= EMBED_MAX_ATTEMPTS; attempt += 1) {
      await task.run(scope(), signal);
      expect(await readDoc(id)).toMatchObject({
        embed_attempts: attempt,
        embed_lease_until: null,
        embed_error: attempt < EMBED_MAX_ATTEMPTS ? null : 'provider_failed',
      });
    }
    provider.setBeforeEmbed(null);
    await task.run(scope(), signal);
    expect(await readDoc(id)).toMatchObject({ embed_attempts: EMBED_MAX_ATTEMPTS, embedded_seq: '0', embed_error: 'provider_failed' });
  });

  it('a failure for a revision that is already outdated does not mark the newer one failed', async () => {
    const id = await createItem('A', { body: 'x' });
    await write(async (tx) => {
      await sql`update search_documents set embed_attempts = ${EMBED_MAX_ATTEMPTS - 1}`.execute(sqlFor(tx));
    });
    tick();
    provider.setBeforeEmbed(async () => {
      provider.setBeforeEmbed(null);
      await updateItemBody(id, 'y');
      throw new Error('inference blew up');
    });
    await task.run(scope(), signal);
    expect(await readDoc(id)).toMatchObject({ embed_attempts: 0, embed_error: null, embed_lease_until: null, embed_seq: '2' });
  });

  it('a lease that is still valid blocks a second claim and an expired lease is claimed again', async () => {
    const id = await createItem('A', { body: 'x' });
    tick();
    const lease = new Date(clock.now().getTime() + EMBED_LEASE_MS);
    await write(async (tx) => {
      await sql`update search_documents set embed_lease_until = ${lease}, embed_attempts = 1`.execute(sqlFor(tx));
    });
    await task.run(scope(), signal);
    expect(await chunks(id)).toHaveLength(0);
    tick(EMBED_LEASE_MS + 1);
    await task.run(scope(), signal);
    expect(await chunks(id)).toHaveLength(2);
    expect(await readDoc(id)).toMatchObject({ embed_attempts: 0, embed_lease_until: null });
  });

  it('purging the entity during inference drops the result without an error', async () => {
    const id = await createItem('Hilang', { body: 'x' });
    tick();
    provider.setBeforeEmbed(async () => {
      provider.setBeforeEmbed(null);
      await write(async (tx) => {
        await tree.trash(tx, id);
        await tree.purge(tx, id);
      });
    });
    await expect(task.run(scope(), signal)).resolves.toBeUndefined();
    expect(await docExists(id)).toBe(false);
    expect(await chunks(id)).toHaveLength(0);
  });

  it('handles at most EMBED_ROUND_SIZE entities per round, oldest request first', async () => {
    const ids: string[] = [];
    for (let i = 0; i < EMBED_ROUND_SIZE + 2; i += 1) {
      ids.push(await createItem(`Item ${i}`, { body: 'x' }));
      clock.advance(1);
    }
    tick();
    const embeddedFlags = () => Promise.all(ids.map(async (id) => (await readDoc(id)).embedded_seq === '1'));
    await task.run(scope(), signal);
    expect(await embeddedFlags()).toEqual(ids.map((_, i) => i < EMBED_ROUND_SIZE));
    await task.run(scope(), signal);
    expect(await embeddedFlags()).toEqual(ids.map(() => true));
  });

  it('strips control characters before they reach the chunk table', async () => {
    const id = await createItem('A', { body: `isi${String.fromCharCode(1)}bersih` });
    tick();
    await task.run(scope(), signal);
    expect(await chunkTexts(id)).toEqual(['', 'isibersih']);
  });

  it('a document whose module row is gone is removed instead of being claimed again', async () => {
    const id = await createItem('Yatim', { body: 'x' });
    const gone = withItemProvider({ toSearchDocument: () => Promise.resolve(null), toChunkSource: () => Promise.resolve(null) });
    const orphaned = createSearchEmbeddingTask({
      uow,
      registry: gone,
      indexer: createSearchIndexer({ registry: gone, clock }),
      provider,
      clock,
      logger: noopLogger,
    });
    let calls = 0;
    provider.setBeforeEmbed(async () => {
      calls += 1;
    });
    tick();
    await orphaned.run(scope(), signal);
    expect(await docExists(id)).toBe(false);
    expect(calls).toBe(0);
  });

  it('a document of a kind no module provides any more is never claimed', async () => {
    const id = await createItem('Tanpa modul', { body: 'x' });
    const orphaned = createSearchEmbeddingTask({
      uow,
      registry: buildRegistry([], PLATFORM_EVENTS),
      indexer,
      provider,
      clock,
      logger: noopLogger,
    });
    tick();
    await orphaned.run(scope(), signal);
    expect(await readDoc(id)).toMatchObject({ embed_attempts: 0, embed_lease_until: null, embedded_seq: '0', embed_error: null });
  });

  it('a document its provider cannot chunk stops after five attempts instead of looping', async () => {
    const id = await createItem('Rusak', { body: 'x' });
    // A provider that describes the item for the keyword index but gives no chunk source breaks its contract.
    const unchunkable = withItemProvider({ toSearchDocument: itemProvider.toSearchDocument, toChunkSource: () => Promise.resolve(null) });
    const broken = createSearchEmbeddingTask({ uow, registry: unchunkable, indexer, provider, clock, logger: noopLogger });
    tick();
    for (let attempt = 1; attempt <= EMBED_MAX_ATTEMPTS + 1; attempt += 1) {
      await broken.run(scope(), signal);
    }
    expect(await readDoc(id)).toMatchObject({
      embed_attempts: EMBED_MAX_ATTEMPTS,
      embed_lease_until: null,
      embedded_seq: '0',
      embed_error: 'provider_failed',
    });
  });
});

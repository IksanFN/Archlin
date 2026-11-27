import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createFakeEmbeddingProvider, FakeClock, noopLogger } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { createMemoryDestination } from '@archlin/testing/logging';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HISTORY_KEPT, searchInputSchema } from '../../contracts';
import type { SearchInput, SearchResponse } from '../../contracts';
import { createEventPublisher, createSpaceService, createTagService, createTreeService, PLATFORM_EVENTS } from '..';
import { createLogger } from '../logging';
import { createSearchEmbeddingTask, EMBED_DEBOUNCE_MS } from './embedding-task';
import { platformHandlers } from './index-handlers';
import { createSearchIndexer } from './indexer';
import { createSearchService } from './search-service';
import type { SearchService } from './search-service';
import type { SearchSettings } from './settings';

const ITEM = 'fixture.item';
const NOW = new Date('2026-11-26T08:00:00.000Z');

// Fake bag-of-words vectors score ~0.55..0.75 on partial token overlap, unlike E5's ~0.8+ cone.
const BASE_SETTINGS: SearchSettings = {
  weights: { fulltext: 1.0, fuzzy: 0.6, semantic: 1.0 },
  semanticThreshold: 0.5,
  fuzzyThreshold: 0.35,
  strategyTimeoutMs: 2_000,
  embedding: { model: 'multilingual-e5-small', dimensions: 384 },
};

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
const tags = createTagService({ tree, ids: systemIds, clock });
const indexer = createSearchIndexer({ registry, clock });

interface CreateItemOptions {
  aliases?: readonly string[];
  body?: string;
  spaceId?: string;
  parentId?: string;
  updatedAt?: Date;
}

const itemsOf = (response: SearchResponse) => {
  if (response.mode === 'empty') throw new Error('expected a results or browse response');
  return response.items;
};
const idsOf = (response: SearchResponse): string[] => itemsOf(response).map((hit) => hit.entityId);

describe('search service', () => {
  let urls: TestDbUrls;
  let ownerA: string;
  let ownerB: string;
  let db: ReturnType<typeof createDatabase>;
  let uow: ReturnType<typeof createOwnerUnitOfWork>;
  let spaceId: string;
  let otherSpaceId: string;
  let signal: AbortSignal;
  let provider: ReturnType<typeof createFakeEmbeddingProvider>;
  let embedTask: ReturnType<typeof createSearchEmbeddingTask>;
  let memoryLog: ReturnType<typeof createMemoryDestination>;
  let service: SearchService;

  const scope = () => issueOwnerScope(ownerA);
  const write = <T>(fn: (tx: WriteTx) => Promise<T>): Promise<T> => uow.write(scope(), fn);

  const makeService = (patch: Partial<SearchSettings> = {}): SearchService =>
    createSearchService({
      uow,
      registry,
      provider,
      settings: { ...BASE_SETTINGS, ...patch },
      clock,
      ids: systemIds,
      logger: createLogger({ level: 'debug', service: 'test', destination: memoryLog }),
    });

  const search = (
    input: { q: string } & Partial<Omit<SearchInput, 'q'>>,
    using: SearchService = service,
    as = scope(),
  ): Promise<SearchResponse> => using.search(as, searchInputSchema.parse({ scope: 'all', filters: {}, ...input }));

  beforeAll(async () => {
    ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
    db = createDatabase({ connectionString: urls.app, applicationName: 'search-service-test', max: 4 });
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
      await client.query('DELETE FROM public.search_history');
      await client.query('DELETE FROM public.entities');
      await client.query('DELETE FROM public.tags');
      await client.query('DELETE FROM public.spaces');
    } finally {
      await client.end();
    }
    memoryLog = createMemoryDestination();
    provider = createFakeEmbeddingProvider();
    embedTask = createSearchEmbeddingTask({ uow, registry, indexer, provider, clock, logger: noopLogger });
    service = makeService();
    spaceId = (await write((tx) => spaces.create(tx, { name: 'Kerja', icon: null }))).id;
    otherSpaceId = (await write((tx) => spaces.create(tx, { name: 'Pribadi', icon: null }))).id;
  });

  const createItem = (title: string, opts: CreateItemOptions = {}): Promise<string> =>
    write(async (tx) => {
      const node = await bareTree.create(tx, {
        kind: ITEM,
        spaceId: opts.spaceId ?? spaceId,
        parentId: opts.parentId ?? null,
        title,
        icon: null,
        placement: 'last',
      });
      await sql`insert into public.fixture_item_texts (owner_id, entity_id, aliases, body)
                values (${ownerOf(tx)}, ${node.id}, ${[...(opts.aliases ?? [])]}::text[], ${opts.body ?? ''})`.execute(sqlFor(tx));
      if (opts.updatedAt !== undefined) {
        await sql`update public.entities set updated_at = ${opts.updatedAt} where id = ${node.id}`.execute(sqlFor(tx));
      }
      await indexer.index(tx, node.id);
      return node.id;
    });

  const embedAll = async (): Promise<void> => {
    clock.advance(EMBED_DEBOUNCE_MS);
    for (;;) {
      const pending = await uow.read(scope(), async (tx) => {
        const { rows } = await sql<{ n: number }>`
          select count(*)::int as n from public.search_documents d
          inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
          where d.embedded_seq < d.embed_seq and d.embed_error is null and e.deleted_at is null`.execute(sqlFor(tx));
        return rows[0]?.n ?? 0;
      });
      if (pending === 0) break;
      await embedTask.run(scope(), signal);
    }
  };

  const historyRows = (): Promise<string[]> =>
    uow.read(scope(), async (tx) => {
      const { rows } = await sql<{ query: string }>`
        select query from public.search_history order by created_at desc, id desc`.execute(sqlFor(tx));
      return rows.map((row) => row.query);
    });

  it('an empty query returns recently viewed entities and the latest history', async () => {
    const first = await createItem('Dibuka pertama');
    const second = await createItem('Dibuka kedua');
    await createItem('Tidak pernah dibuka');
    await write((tx) => tree.recordView(tx, first));
    clock.advance(1_000);
    await write((tx) => tree.recordView(tx, second));
    for (let n = 1; n <= 6; n += 1) {
      clock.advance(1_000);
      await write((tx) => service.recordQuery(tx, `query ${n}`));
    }

    const response = await search({ q: '' });

    expect(response.mode).toBe('empty');
    if (response.mode !== 'empty') return;
    expect(response.recent.map((hit) => hit.entityId)).toEqual([second, first]);
    expect(response.recent[0]).toMatchObject({ title: 'Dibuka kedua', spaceSlug: 'kerja', reasons: [], snippet: [] });
    expect(response.history).toEqual(['query 6', 'query 5', 'query 4', 'query 3', 'query 2']);
  });

  it('a query of only punctuation is empty, and an empty query with a filter browses', async () => {
    const id = await createItem('Catatan');
    expect((await search({ q: '!!! ???' })).mode).toBe('empty');
    const filtered = await search({ q: '', filters: { spaceIds: [spaceId] } });
    expect(filtered).toMatchObject({ mode: 'browse', hasMore: false, degraded: [] });
    expect(idsOf(filtered)).toEqual([id]);
  });

  it('an exclusion-only query browses by update time without that word', async () => {
    const older = await createItem('Sertifikat TLS', { updatedAt: new Date('2026-11-20T00:00:00.000Z') });
    const newer = await createItem('Sertifikat internal', { updatedAt: new Date('2026-11-24T00:00:00.000Z') });
    const dropped = await createItem('Sertifikat wildcard', { updatedAt: new Date('2026-11-25T00:00:00.000Z') });

    const r = await search({ q: '-wildcard' });

    expect(r).toMatchObject({ mode: 'browse', degraded: [] });
    expect(idsOf(r)).toEqual([newer, older]);
    expect(idsOf(r)).not.toContain(dropped);
  });

  it('browse pages by update time with an honest hasMore', async () => {
    for (let n = 0; n < 5; n += 1) {
      await createItem(`Browse ${n}`, { updatedAt: new Date(Date.UTC(2026, 10, 10 + n)) });
    }
    const firstPage = await search({ q: '', filters: { spaceIds: [spaceId] }, limit: 3 });
    const secondPage = await search({ q: '', filters: { spaceIds: [spaceId] }, limit: 3, offset: 3 });
    expect(itemsOf(firstPage).map((hit) => hit.title)).toEqual(['Browse 4', 'Browse 3', 'Browse 2']);
    expect(firstPage).toMatchObject({ hasMore: true });
    expect(itemsOf(secondPage).map((hit) => hit.title)).toEqual(['Browse 1', 'Browse 0']);
    expect(secondPage).toMatchObject({ hasMore: false });
  });

  it('queries made of tsquery metacharacters answer empty or results, never an error', async () => {
    await createItem('Catatan', { body: 'isi' });
    for (const q of [`&|!():*<>'\\`, '"', '-', '""', '😀', 'x'.repeat(200), "'; drop table entities; --"]) {
      await expect(search({ q })).resolves.toHaveProperty('mode');
    }
  });

  it('fuses strategies and labels why each hit matched', async () => {
    const id = await createItem('Deploy', { aliases: ['naikin ke prod'], body: 'rilis' });
    await embedAll();

    const r = await search({ q: 'naikin' });

    expect(r).toMatchObject({ mode: 'results', degraded: [] });
    expect(itemsOf(r)[0]).toMatchObject({
      entityId: id,
      kind: ITEM,
      title: 'Deploy',
      reasons: expect.arrayContaining(['keyword', 'alias']),
      spaceSlug: 'kerja',
      spaceName: 'Kerja',
      breadcrumbs: [],
    });
  });

  it('a hit found only by meaning is labelled semantic', async () => {
    const id = await createItem('Rollback', { body: 'rollback postgres' });
    await embedAll();
    const r = await search({ q: 'postgres rollback database' });
    const hit = itemsOf(r).find((item) => item.entityId === id);
    expect(hit?.reasons).toContain('semantic');
  });

  it('hits carry their ancestors from the root down', async () => {
    const root = await createItem('Akar');
    const middle = await createItem('Tengah', { parentId: root });
    const leaf = await createItem('Daun unik', { parentId: middle });

    const r = await search({ q: 'daun' });

    expect(itemsOf(r)[0]).toMatchObject({
      entityId: leaf,
      parentId: middle,
      breadcrumbs: [
        { id: root, title: 'Akar', icon: null },
        { id: middle, title: 'Tengah', icon: null },
      ],
    });
  });

  it('a provider that is not ready marks semantic as degraded and still returns keyword hits', async () => {
    await createItem('Deploy', { body: 'rilis' });
    provider.setStatus('loading');
    const r = await search({ q: 'deploy' });
    expect(r).toMatchObject({ mode: 'results', degraded: ['semantic'] });
    expect(itemsOf(r).length).toBeGreaterThan(0);
  });

  it('a semantic strategy past its deadline is degraded and the answer still arrives', async () => {
    await createItem('Deploy', { body: 'rilis' });
    await embedAll();
    const lateMs = 3_000;
    provider.setDelay(lateMs);
    const quick = makeService({ strategyTimeoutMs: 1_000 });
    const started = Date.now();
    try {
      const r = await search({ q: 'deploy' }, quick);
      expect(r).toMatchObject({ degraded: ['semantic'] });
      expect(itemsOf(r).length).toBeGreaterThan(0);
      expect(Date.now() - started).toBeLessThan(2_500);
      expect(memoryLog.text()).toContain('"errorCode":"deadline"');
    } finally {
      // The abandoned semantic call must finish before the next test's cleanup touches the database.
      provider.setDelay(0);
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, started + lateMs + 500 - Date.now())));
    }
  });

  it('a strategy with weight zero is not run and not reported as degraded', async () => {
    await createItem('Deploy', { body: 'rilis' });
    provider.setStatus('error');
    const r = await search({ q: 'deploy' }, makeService({ weights: { fulltext: 1, fuzzy: 0.6, semantic: 0 } }));
    expect(r).toMatchObject({ mode: 'results', degraded: [] });
    expect(provider.calls.queries).toBe(0);
  });

  it('pages through the fused list with an honest hasMore', async () => {
    const created: string[] = [];
    for (let n = 0; n < 25; n += 1) created.push(await createItem(`Catatan ${n}`, { body: 'isi' }));

    const firstPage = await search({ q: 'catatan', limit: 20 });
    const secondPage = await search({ q: 'catatan', limit: 20, offset: 20 });

    expect(itemsOf(firstPage)).toHaveLength(20);
    expect(firstPage).toMatchObject({ hasMore: true });
    expect(itemsOf(secondPage)).toHaveLength(5);
    expect(secondPage).toMatchObject({ hasMore: false });
    expect(new Set([...idsOf(firstPage), ...idsOf(secondPage)])).toEqual(new Set(created));
  });

  it('search right after a cross-space move filters by the new space', async () => {
    const id = await createItem('Pindah aku', {});
    await write((tx) =>
      tree.move(tx, { entityId: id, targetSpaceId: otherSpaceId, newParentId: null, beforeId: null, afterId: null }),
    );
    expect(idsOf(await search({ q: 'pindah', filters: { spaceIds: [spaceId] } }))).not.toContain(id);
    expect(idsOf(await search({ q: 'pindah', filters: { spaceIds: [otherSpaceId] } }))).toContain(id);
  });

  it('a trashed subtree disappears and returns on restore', async () => {
    const parent = await createItem('Subtree induk');
    const child = await createItem('Subtree anak', { parentId: parent });

    const { rootId } = await write((tx) => tree.trash(tx, parent));
    expect(idsOf(await search({ q: 'subtree' }))).toEqual([]);

    await write((tx) => tree.restore(tx, rootId));
    expect(idsOf(await search({ q: 'subtree' }))).toEqual(expect.arrayContaining([parent, child]));
  });

  it('an archived space is hidden unless it is filtered explicitly', async () => {
    const id = await createItem('Arsip kenangan', { spaceId: otherSpaceId });
    await write((tx) => spaces.archive(tx, otherSpaceId));
    expect(idsOf(await search({ q: 'kenangan' }))).not.toContain(id);
    expect(idsOf(await search({ q: 'kenangan', filters: { spaceIds: [otherSpaceId] } }))).toContain(id);
  });

  it('a tag change is visible to the tag filter in the same request', async () => {
    const id = await createItem('Berlabel');
    await write((tx) => tags.setForEntity(tx, id, ['penting']));
    const tagId = (await uow.read(scope(), (tx) => tags.forEntity(tx, id)))[0]?.id;
    expect(tagId).toBeDefined();
    expect(idsOf(await search({ q: 'berlabel', filters: { tagIds: [tagId ?? ''] } }))).toEqual([id]);

    await write((tx) => tags.setForEntity(tx, id, []));
    expect(idsOf(await search({ q: 'berlabel', filters: { tagIds: [tagId ?? ''] } }))).toEqual([]);
  });

  it('rejects an unknown scope and a reversed date range', async () => {
    await expect(search({ q: 'x', scope: ['fixture.part'] })).rejects.toMatchObject({ code: 'unknown_scope' });
    await expect(search({ q: 'x', filters: { from: '2026-11-10', to: '2026-11-01' } })).rejects.toMatchObject({
      code: 'invalid_date_range',
    });
    await expect(search({ q: '', scope: ['fixture.part'] })).rejects.toMatchObject({ code: 'unknown_scope' });
  });

  it('lists the searchable kinds as scopes', () => {
    expect(service.scopes()).toEqual([{ kind: ITEM, label: 'Item' }]);
  });

  it('never writes the query text to the log', async () => {
    await createItem('ZXQSENTINEL rahasia', { body: 'isi ZXQSENTINEL rahasia' });
    provider.setStatus('error');

    const r = await search({ q: 'ZXQSENTINEL rahasia' });

    expect(itemsOf(r).length).toBeGreaterThan(0);
    expect(memoryLog.text()).toContain('search strategy degraded');
    expect(memoryLog.text()).not.toContain('ZXQSENTINEL');
    expect(memoryLog.text()).not.toContain('rahasia');
  });

  it('recordQuery keeps twenty distinct queries and clearHistory removes them', async () => {
    const record = async (query: string) => {
      clock.advance(1_000);
      await write((tx) => service.recordQuery(tx, query));
    };
    await record('alpha');
    for (let n = 0; n < 10; n += 1) await record(`p${n}`);
    await record('ALPHA');
    await record('   ');
    for (let n = 0; n < 14; n += 1) await record(`r${n}`);

    const kept = await historyRows();

    expect(kept).toHaveLength(HISTORY_KEPT);
    expect(new Set(kept.map((query) => query.toLowerCase())).size).toBe(HISTORY_KEPT);
    expect(kept).toContain('ALPHA');
    expect(kept).not.toContain('alpha');
    expect(kept).not.toContain('p0');
    expect(kept[0]).toBe('r13');

    expect(await write((tx) => service.clearHistory(tx))).toBe(HISTORY_KEPT);
    expect(await historyRows()).toEqual([]);
  });

  it('owner B never sees owner A hits or history', async () => {
    const id = await createItem('Rahasia milik A', { body: 'isi' });
    await write((tx) => tree.recordView(tx, id));
    await write((tx) => service.recordQuery(tx, 'rahasia'));
    const asB = issueOwnerScope(ownerB);

    expect(itemsOf(await search({ q: 'rahasia' }, service, asB))).toEqual([]);
    expect(await search({ q: '', filters: { spaceIds: [spaceId] } }, service, asB)).toMatchObject({ items: [] });
    expect(await search({ q: '' }, service, asB)).toEqual({ mode: 'empty', recent: [], history: [] });
    expect(await uow.write(asB, (tx) => service.clearHistory(tx))).toBe(0);
    expect(await historyRows()).toEqual(['rahasia']);
  });
});

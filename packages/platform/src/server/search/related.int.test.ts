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
import { createSpaceService, createTreeService } from '../entities';
import { createEventPublisher } from '../events';
import { createLogger } from '../logging';
import { PLATFORM_EVENTS } from '../platform-events';
import { createSearchEmbeddingTask, EMBED_DEBOUNCE_MS } from './embedding-task';
import { createSearchIndexer } from './indexer';
import { createSearchService } from './search-service';
import type { SearchService } from './search-service';
import type { SearchSettings } from './settings';

const ITEM = 'fixture.item';
const NOW = new Date('2026-12-04T05:00:00.000Z');
const SETTINGS: SearchSettings = {
  weights: { fulltext: 1.0, fuzzy: 0.6, semantic: 1.0 },
  semanticThreshold: 0.5,
  fuzzyThreshold: 0.35,
  strategyTimeoutMs: 2_000,
  embedding: { model: 'multilingual-e5-small', dimensions: 384 },
};
const NGINX =
  'Jika layanan nginx mati, jalankan restart nginx lalu periksa catatan akses di server web produksi sebelum membuat laporan.';

const clock = new FakeClock(NOW);
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher: createEventPublisher({ registry, ids: systemIds, clock }), clock, ids: systemIds });
const indexer = createSearchIndexer({ registry, clock });

let urls: TestDbUrls;
let ownerA: string;
let ownerB: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let provider: ReturnType<typeof createFakeEmbeddingProvider>;
let logs: ReturnType<typeof createMemoryDestination>;
let service: SearchService;
let spaceId: string;

const scope = () => issueOwnerScope(ownerA);
const write = <T>(work: (tx: WriteTx) => Promise<T>): Promise<T> => uow.write(scope(), work);

beforeAll(async () => {
  ({ urls, ownerA, ownerB } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'related-test', max: 4 });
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
  provider = createFakeEmbeddingProvider();
  logs = createMemoryDestination();
  service = createSearchService({
    uow,
    registry,
    provider,
    settings: SETTINGS,
    clock,
    ids: systemIds,
    logger: createLogger({ level: 'debug', service: 'test', destination: logs }),
  });
  spaceId = (await write((tx) => spaces.create(tx, { name: 'Kerja', icon: null }))).id;
});

const createItem = (title: string, body: string, space = spaceId): Promise<string> =>
  write(async (tx) => {
    const node = await tree.create(tx, { kind: ITEM, spaceId: space, parentId: null, title, icon: null, placement: 'last' });
    await sql`insert into public.fixture_item_texts (owner_id, entity_id, body)
              values (${ownerOf(tx)}, ${node.id}, ${body})`.execute(sqlFor(tx));
    await indexer.index(tx, node.id);
    return node.id;
  });

const embedAll = async (): Promise<void> => {
  const task = createSearchEmbeddingTask({ uow, registry, indexer, provider, clock, logger: noopLogger });
  clock.advance(EMBED_DEBOUNCE_MS);
  await task.run(scope(), new AbortController().signal);
};

const related = (text: string, patch: { kinds?: string[]; limit?: number; as?: string } = {}) =>
  service.related(issueOwnerScope(patch.as ?? ownerA), { text, kinds: patch.kinds ?? [ITEM], limit: patch.limit ?? 3 });

describe('SearchService.related', () => {
  it('a capture copied from a note body finds that note first with word similarity at least 0.8', async () => {
    const nginx = await createItem('Restart nginx', NGINX);
    await createItem('Cuti tahunan', 'Pengajuan cuti dikirim ke atasan dua minggu sebelumnya.');
    await embedAll();

    const result = await related(NGINX);

    expect(result.degraded).toEqual([]);
    const [first] = result.items;
    expect(first?.hit).toMatchObject({ entityId: nginx, title: 'Restart nginx', spaceSlug: 'kerja' });
    expect(first?.hit.reasons).toEqual(['keyword', 'semantic']);
    expect(first?.hit.snippet.length).toBeGreaterThan(0);
    expect(first?.trigram).toBeGreaterThanOrEqual(0.8);
    expect(first?.semantic).toBeGreaterThanOrEqual(SETTINGS.semanticThreshold);
  });

  it('matches any word of a long chat copy, quoted and hyphenated ones included', async () => {
    const nginx = await createItem('Restart nginx', NGINX);
    provider.setStatus('loading');
    const chat = `[04/12/26 14.05] Rudi: tolong cek "nginx" -produksi ya\n${'obrolan panjang tanpa kaitan '.repeat(40)}`;
    expect((await related(chat)).items.map((item) => item.hit.entityId)).toEqual([nginx]);
  });

  it('reads words past the length a typed query is clipped to', async () => {
    const nginx = await createItem('Restart nginx', NGINX);
    provider.setStatus('loading');
    // A copy of many short replies: few distinct words, the subject only far down.
    const chat = `${'ok siap '.repeat(40)}nginx`;
    expect((await related(chat)).items.map((item) => item.hit.entityId)).toEqual([nginx]);
  });

  it('with the model unavailable it answers keyword matches and reports semantic as degraded', async () => {
    const nginx = await createItem('Restart nginx', NGINX);
    provider.setStatus('loading');
    const result = await related('server nginx bermasalah');
    expect(result.degraded).toEqual(['semantic']);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ hit: { entityId: nginx, reasons: ['keyword'] }, semantic: null });
    expect(logs.text()).not.toContain('bermasalah');
  });

  it('trashed entities, archived spaces and kinds outside the input never appear', async () => {
    const kept = await createItem('nginx hidup', NGINX);
    const trashed = await createItem('nginx dibuang', NGINX);
    const old = (await write((tx) => spaces.create(tx, { name: 'Arsip', icon: null }))).id;
    await createItem('nginx arsip', NGINX, old);
    await embedAll();
    await write((tx) => tree.trash(tx, trashed));
    await write((tx) => spaces.archive(tx, old));

    expect((await related(NGINX, { limit: 10 })).items.map((item) => item.hit.entityId)).toEqual([kept]);
    expect((await related(NGINX, { kinds: ['fixture.part'] })).items).toEqual([]);
    expect((await related(NGINX, { kinds: [] })).items).toEqual([]);
    expect((await related(NGINX, { as: ownerB })).items).toEqual([]);
  });

  it('returns at most the requested number of notes', async () => {
    for (let i = 1; i <= 5; i += 1) await createItem(`nginx ${i}`, NGINX);
    await embedAll();
    expect((await related(NGINX, { limit: 3 })).items).toHaveLength(3);
  });

  it('a capture with no usable term and no model answers an empty list', async () => {
    await createItem('Restart nginx', NGINX);
    provider.setStatus('loading');
    expect(await related('!!! ?? di ke')).toEqual({ items: [], degraded: ['semantic'] });
  });
});

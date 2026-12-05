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
import { trigramScores } from './related';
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

  it('gives long-text work its own budget past the search deadline', async () => {
    await createItem('Restart nginx', NGINX);
    await embedAll();
    // Embedding 1,000 characters took about 300 ms on the dev laptop, the whole search deadline.
    provider.setDelay(500);
    const tight = createSearchService({
      uow,
      registry,
      provider,
      settings: { ...SETTINGS, strategyTimeoutMs: 300 },
      clock,
      ids: systemIds,
      logger: noopLogger,
    });
    const result = await tight.related(scope(), { text: NGINX, kinds: [ITEM], limit: 3 });
    expect(result.degraded).toEqual([]);
    expect(result.items[0]?.hit.reasons).toEqual(['keyword', 'semantic']);
  });

  it('logs its degradations under its own message so the search signal stays clean', async () => {
    await createItem('Restart nginx', NGINX);
    provider.setStatus('loading');
    await related('server nginx bermasalah');
    expect(logs.text()).toContain('related strategy degraded');
    expect(logs.text()).not.toContain('search strategy degraded');
  });

  it('compares word similarity with the first eight thousand characters of a note only', async () => {
    const filler = 'rapat mingguan tim tanpa kaitan apa pun. '.repeat(220);
    expect(filler).toHaveLength(9_020);
    const long = await createItem('Panduan panjang', `${filler}${NGINX}`);
    provider.setStatus('loading');
    const [first] = (await related(NGINX)).items;
    expect(first?.hit.entityId).toBe(long);
    expect(first?.trigram).toBeLessThan(0.5);
  });

  it('runs word similarity under a statement deadline', async () => {
    const words = ['server', 'nginx', 'restart', 'produksi', 'laporan', 'akses', 'periksa', 'layanan', 'jaringan', 'memori'];
    const text = (count: number) => Array.from({ length: count }, (_, i) => words[(i * 7) % words.length]).join(' ');
    const id = await createItem('Panduan panjang', text(1_200));
    // Shared words make word_similarity scan for tens of milliseconds, far past one.
    await expect(trigramScores(uow, scope(), { text: text(140), entityIds: [id], timeoutMs: 1 })).rejects.toMatchObject({
      code: '57014',
    });
  });

  it('a failed word similarity step keeps the hits and their snippets and reports fuzzy as degraded', async () => {
    const nginx = await createItem('Restart nginx', NGINX);
    await embedAll();
    // Postgres refuses NUL in a parameter; only the word similarity step sends the capture text itself.
    const result = await related(`${NGINX}\u0000`);
    expect(result.degraded).toEqual(['fuzzy']);
    expect(result.items[0]).toMatchObject({ hit: { entityId: nginx }, trigram: null });
    expect(result.items[0]?.hit.snippet.length).toBeGreaterThan(0);
    expect(logs.text()).toContain('related strategy degraded');
  });
});

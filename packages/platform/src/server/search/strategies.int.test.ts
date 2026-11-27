import { createHash } from 'node:crypto';
import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { buildRegistry, defineModule, systemIds } from '@archlin/kernel';
import type { ReadTx, SearchDocument, SearchProvider, WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { createFakeEmbeddingProvider, FakeClock, noopLogger } from '@archlin/testing/fakes';
import { fixtureItemSearchProvider, fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SearchInput } from '../../contracts';
import { createEventPublisher, createSpaceService, createTagService, createTreeService, PLATFORM_EVENTS } from '..';
import { embeddingGeneration } from './chunker';
import { createSearchEmbeddingTask, EMBED_DEBOUNCE_MS } from './embedding-task';
import { resolveFilters } from './filters';
import type { RankedHit } from './fusion';
import { platformHandlers } from './index-handlers';
import { createSearchIndexer } from './indexer';
import { parseQuery, toTsQueries } from './query-parser';
import type { SearchSettings } from './settings';
import {
  createFullTextStrategy,
  createFuzzyStrategy,
  createSemanticStrategy,
  semanticSql,
  StrategyUnavailableError,
} from './strategies';

const ITEM = 'fixture.item';
const PART = 'fixture.part';
const NOW = new Date('2026-11-26T08:00:00.000Z');

// Fake bag-of-words vectors score ~0.55..0.75 on partial token overlap, unlike E5's ~0.8+ cone.
const BASE_SETTINGS: SearchSettings = {
  weights: { fulltext: 1.0, fuzzy: 0.6, semantic: 1.0 },
  semanticThreshold: 0.5,
  fuzzyThreshold: 0.35,
  strategyTimeoutMs: 2_000,
  embedding: { model: 'multilingual-e5-small', dimensions: 384 },
};

const noteTypesByEntity = new Map<string, string>();

const itemSearchProvider: SearchProvider = {
  async toSearchDocument(entityId, tx) {
    const doc = await fixtureItemSearchProvider.toSearchDocument(entityId, tx);
    if (doc === null) return null;
    return { ...doc, noteTypeId: noteTypesByEntity.get(entityId) ?? null };
  },
  toChunkSource: fixtureItemSearchProvider.toChunkSource,
};

async function loadPartDocument(entityId: string, tx: ReadTx): Promise<SearchDocument | null> {
  const { rows } = await sql<{ title: string }>`
    select title from public.entities where id = ${entityId} and kind = ${PART}`.execute(sqlFor(tx));
  const row = rows[0];
  if (row === undefined) return null;
  return { title: row.title, aliases: [], contextText: '', bodyText: '', summary: null, noteTypeId: null };
}

const partSearchProvider: SearchProvider = {
  toSearchDocument: loadPartDocument,
  async toChunkSource(entityId, tx) {
    const doc = await loadPartDocument(entityId, tx);
    if (doc === null) return null;
    return { title: doc.title, contextText: '', sections: [] };
  },
};

const testFixtureModule = defineModule({
  id: fixtureModule.id,
  entityKinds: {
    item: { label: 'Item', icon: 'cube', treeable: true, search: itemSearchProvider },
    part: { label: 'Part', icon: 'paperclip', treeable: true, search: partSearchProvider },
  },
  blobReferences: fixtureModule.blobReferences,
  events: fixtureModule.events,
  eventHandlers: fixtureModule.eventHandlers,
});

const clock = new FakeClock(NOW);
const registry = buildRegistry([testFixtureModule], PLATFORM_EVENTS, platformHandlers({ clock }));
const bareRegistry = buildRegistry([testFixtureModule], PLATFORM_EVENTS);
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

const ids = (hits: readonly RankedHit[]): string[] => hits.map((hit) => hit.entityId);

interface CreateItemOptions {
  aliases?: readonly string[];
  body?: string;
  spaceId?: string;
  noteTypeId?: string;
  tags?: readonly string[];
  kind?: typeof ITEM | typeof PART;
  updatedAt?: Date;
}

type FilterOpts = Partial<Pick<SearchInput, 'scope' | 'filters'>>;

describe('search strategies', () => {
  let urls: TestDbUrls;
  let ownerA: string;
  let db: ReturnType<typeof createDatabase>;
  let uow: ReturnType<typeof createOwnerUnitOfWork>;
  let spaceId: string;
  let signal: AbortSignal;
  let provider: ReturnType<typeof createFakeEmbeddingProvider>;
  let embedTask: ReturnType<typeof createSearchEmbeddingTask>;

  const scope = () => issueOwnerScope(ownerA);
  const write = <T>(fn: (tx: WriteTx) => Promise<T>): Promise<T> => uow.write(scope(), fn);

  beforeAll(async () => {
    ({ urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
    db = createDatabase({ connectionString: urls.app, applicationName: 'search-strategies-test', max: 4 });
    uow = createOwnerUnitOfWork(db);
    signal = new AbortController().signal;
  });

  afterAll(async () => {
    await db.destroy();
  });

  beforeEach(async () => {
    clock.set(NOW);
    noteTypesByEntity.clear();
    const client = new pg.Client({ connectionString: urls.migrator });
    await client.connect();
    try {
      await client.query('DELETE FROM public.entities');
      await client.query('DELETE FROM public.tags');
      await client.query('DELETE FROM public.spaces');
    } finally {
      await client.end();
    }
    provider = createFakeEmbeddingProvider();
    embedTask = createSearchEmbeddingTask({ uow, registry, indexer, provider, clock, logger: noopLogger });
    spaceId = (await write((tx) => spaces.create(tx, { name: 'Utama', icon: null }))).id;
  });

  const createItem = (title: string, opts: CreateItemOptions = {}): Promise<string> =>
    write(async (tx) => {
      const kind = opts.kind ?? ITEM;
      const targetSpace = opts.spaceId ?? spaceId;
      const node = await bareTree.create(tx, {
        kind,
        spaceId: targetSpace,
        parentId: null,
        title,
        icon: null,
        placement: 'last',
      });
      if (kind === ITEM) {
        await sql`insert into public.fixture_item_texts (owner_id, entity_id, aliases, body)
                  values (${ownerOf(tx)}, ${node.id}, ${[...(opts.aliases ?? [])]}::text[], ${opts.body ?? ''})`.execute(sqlFor(tx));
      }
      if (opts.noteTypeId !== undefined) {
        noteTypesByEntity.set(node.id, opts.noteTypeId);
      }
      if (opts.tags !== undefined && opts.tags.length > 0) {
        await tags.setForEntity(tx, node.id, opts.tags);
      }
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

  const buildCtx = async (q: string, opts: FilterOpts = {}) => {
    const query = parseQuery(q);
    const ts = toTsQueries(query);
    const filters = await uow.read(scope(), (tx) =>
      resolveFilters(tx, { scope: opts.scope ?? 'all', filters: opts.filters ?? {} }, registry),
    );
    return { scope: scope(), query, ts, filters };
  };

  const fulltext = async (q: string, opts?: FilterOpts): Promise<RankedHit[]> =>
    createFullTextStrategy({ uow, settings: BASE_SETTINGS }).search(await buildCtx(q, opts));

  const fuzzyWith = async (patch: Partial<SearchSettings>, q: string, opts?: FilterOpts): Promise<RankedHit[]> =>
    createFuzzyStrategy({ uow, settings: { ...BASE_SETTINGS, ...patch } }).search(await buildCtx(q, opts));

  const fuzzy = (q: string, opts?: FilterOpts): Promise<RankedHit[]> => fuzzyWith({}, q, opts);

  const semanticWith = async (patch: Partial<SearchSettings>, q: string, opts?: FilterOpts): Promise<RankedHit[]> =>
    createSemanticStrategy({ uow, provider, settings: { ...BASE_SETTINGS, ...patch } }).search(await buildCtx(q, opts));

  const semantic = (q: string, opts?: FilterOpts): Promise<RankedHit[]> => semanticWith({}, q, opts);

  const insertChunkOfGeneration = async (
    entityId: string,
    generation: string,
    opts: { chunkIndex?: number; text?: string; vectorText?: string } = {},
  ): Promise<void> => {
    const text = opts.text ?? 'generasi lama';
    const vector = await provider.embedQuery(opts.vectorText ?? 'rollback postgres');
    const literal = `[${vector.join(',')}]`;
    const hash = createHash('sha256').update(`${generation}\n${text}`).digest('hex');
    await write(async (tx) => {
      await sql`
        insert into public.search_chunks (owner_id, entity_id, model_key, chunk_index, heading_path, text, input_hash, embedding, created_at)
        values (${ownerOf(tx)}, ${entityId}, ${generation}, ${opts.chunkIndex ?? 0}, '', ${text}, ${hash}, ${literal}::vector, ${clock.now()})`.execute(
        sqlFor(tx),
      );
    });
  };

  const insertRandomChunks = async (count: number): Promise<void> => {
    const generation = embeddingGeneration(provider.modelKey ?? '');
    const anchor = await createItem('Anchor HNSW', { body: 'rollback postgres' });
    const dims = provider.dimensions;
    const batchSize = 200;
    const entityCount = Math.ceil(count / 100);
    const entityIds: string[] = [];
    for (let i = 0; i < entityCount; i += 1) {
      entityIds.push(await createItem(`Random ${i}`, { body: `dokumen acak ${i}` }));
    }

    let seed = 42;
    const nextFloat = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff - 0.5;
    };
    const randomVector = (): string => {
      const vec = new Array<number>(dims);
      let normSq = 0;
      for (let d = 0; d < dims; d += 1) {
        const v = nextFloat();
        vec[d] = v;
        normSq += v * v;
      }
      const norm = Math.sqrt(normSq) || 1;
      return `[${vec.map((v) => (v / norm).toFixed(5)).join(',')}]`;
    };

    let inserted = 0;
    while (inserted < count) {
      const end = Math.min(inserted + batchSize, count);
      const batch: Array<{ entityId: string; chunkIndex: number; vector: string; hash: string }> = [];
      for (let i = inserted; i < end; i += 1) {
        const entityId = entityIds[Math.floor(i / 100)] ?? anchor;
        const chunkIndex = i % 100;
        const hash = createHash('sha256').update(`rand-${i}`).digest('hex');
        batch.push({ entityId, chunkIndex, vector: randomVector(), hash });
      }
      await write(async (tx) => {
        const owned = ownerOf(tx);
        const now = clock.now();
        const values = batch.map(
          (row) =>
            sql`(${owned}, ${row.entityId}, ${generation}, ${row.chunkIndex}, '', ${'acak'}, ${row.hash}, ${row.vector}::vector, ${now})`,
        );
        await sql`
          insert into public.search_chunks (owner_id, entity_id, model_key, chunk_index, heading_path, text, input_hash, embedding, created_at)
          values ${sql.join(values)}`.execute(sqlFor(tx));
      });
      inserted = end;
    }

    const client = new pg.Client({ connectionString: urls.migrator });
    await client.connect();
    try {
      await client.query('ANALYZE public.search_chunks');
      await client.query('ANALYZE public.search_documents');
      await client.query('ANALYZE public.entities');
      await client.query('ANALYZE public.spaces');
    } finally {
      await client.end();
    }
  };

  const explainSemantic = async (q: string): Promise<unknown> => {
    const ctx = await buildCtx(q);
    const vector = await provider.embedQuery(ctx.query.text);
    const generation = embeddingGeneration(provider.modelKey ?? '');
    return uow.read(scope(), async (tx) => {
      const dbTx = sqlFor(tx);
      await sql`select set_config('hnsw.iterative_scan', 'relaxed_order', true)`.execute(dbTx);
      await sql`select set_config('hnsw.ef_search', '100', true)`.execute(dbTx);
      const { rows } = await sql<{ 'QUERY PLAN': unknown }>`
        explain (format json) ${semanticSql(ctx, vector, generation, BASE_SETTINGS.semanticThreshold)}`.execute(dbTx);
      return rows[0]?.['QUERY PLAN'];
    });
  };

  it('fulltext ranks a title match above a body match and finds prefixes', async () => {
    const title = await createItem('Rollback Postgres', { body: 'lain' });
    const body = await createItem('Catatan', { body: 'rollback dijalankan' });
    expect(ids(await fulltext('rollb'))).toEqual([title, body]);
  });

  it('fulltext flags alias matches and marks headline words', async () => {
    const id = await createItem('Deploy', { aliases: ['naikin ke prod'], body: 'jalankan pg_restore lalu cek' });
    expect((await fulltext('naikin'))[0]).toMatchObject({ entityId: id, alias: true, snippet: null });
    expect((await fulltext('restore'))[0]?.snippet).toContainEqual({
      text: expect.stringMatching(/restore/),
      mark: true,
    });
  });

  it('an excluded word is excluded from fuzzy and semantic candidates too', async () => {
    const keep = await createItem('Sertifikat TLS', { body: 'rotasi biasa' });
    const drop = await createItem('Sertifikat wildcard', { body: 'rotasi wildcard' });
    await embedAll();
    expect(ids(await fuzzy('sertifikat rotasi'))).toContain(drop);
    expect(ids(await semantic('sertifikat rotasi'))).toContain(drop);
    for (const run of [fulltext, fuzzy, semantic]) {
      expect(ids(await run('sertifikat rotasi -wildcard'))).not.toContain(drop);
    }
    expect(ids(await fulltext('sertifikat -wildcard'))).toContain(keep);
  });

  it('a phrase constrains every strategy', async () => {
    const match = await createItem('Catatan rilis', { body: 'uji dua kali sebelum deploy' });
    const separated = await createItem('Catatan rilis', { body: 'dua langkah lalu satu kali deploy' });
    await embedAll();
    for (const run of [fulltext, fuzzy, semantic]) {
      const found = ids(await run('"dua kali" catatan rilis'));
      expect(found).toContain(match);
      expect(found).not.toContain(separated);
    }
  });

  it('fuzzy finds a typo and honours the threshold', async () => {
    const id = await createItem('Rollback Postgres', {});
    expect(ids(await fuzzy('rolback postgre'))).toEqual([id]);
    expect(await fuzzyWith({ fuzzyThreshold: 0.95 }, 'rolback postgre')).toEqual([]);
    expect(await fuzzy('ro')).toEqual([]);
  });

  it('semantic groups chunks per entity, keeps the best chunk and reads only the active generation', async () => {
    const id = await createItem('A', { body: 'satu\nrollback postgres\ntiga' });
    await embedAll();
    const activeGeneration = embeddingGeneration(provider.modelKey ?? '');
    await insertChunkOfGeneration(id, activeGeneration, {
      chunkIndex: 10,
      text: 'rollback parsial jauh sekali',
      vectorText: 'rollback parsial jauh sekali',
    });
    await insertChunkOfGeneration(id, 'old@x/q8/c1', {
      chunkIndex: 0,
      text: 'generasi lama',
      vectorText: 'rollback postgres',
    });
    const hits = await semantic('rollback postgres');
    expect(hits.filter((h) => h.entityId === id)).toHaveLength(1);
    expect(hits[0]?.snippet?.[0]?.text).toContain('rollback postgres');
    expect(hits[0]?.snippet?.[0]?.text).not.toContain('generasi lama');
    expect(await semanticWith({ semanticThreshold: 0.85 }, 'rollback postgres')).toEqual([]);
  });

  it('semantic throws embedding_unavailable when the provider is not ready', async () => {
    provider.setStatus('error');
    await expect(semantic('x')).rejects.toBeInstanceOf(StrategyUnavailableError);
    await expect(semantic('x')).rejects.toMatchObject({ code: 'embedding_unavailable' });
  });

  it('filters by space, note type, tag, kind and date, and hides archived spaces unless asked', async () => {
    const otherSpace = (await write((tx) => spaces.create(tx, { name: 'Lain', icon: null }))).id;
    const archivedSpace = (await write((tx) => spaces.create(tx, { name: 'Arsip', icon: null }))).id;

    const noteTypeA = systemIds.uuidv7();
    const noteTypeB = systemIds.uuidv7();

    const inDefault = await createItem('Arsitektur default', {
      noteTypeId: noteTypeA,
      tags: ['alpha'],
      // 2026-11-26 00:30 Asia/Jakarta (UTC+7)
      updatedAt: new Date('2026-11-25T17:30:00.000Z'),
    });
    const inOther = await createItem('Arsitektur lain', {
      spaceId: otherSpace,
      noteTypeId: noteTypeB,
      tags: ['beta'],
      // 2026-11-25 23:30 Asia/Jakarta (UTC+7)
      updatedAt: new Date('2026-11-25T16:30:00.000Z'),
    });
    const inArchived = await createItem('Arsitektur arsip', {
      spaceId: archivedSpace,
      updatedAt: new Date('2026-11-26T08:00:00.000Z'),
    });
    await write((tx) => spaces.archive(tx, archivedSpace));
    const partItem = await createItem('Arsitektur part', {
      kind: PART,
      updatedAt: new Date('2026-11-26T08:00:00.000Z'),
    });
    const trashed = await createItem('Arsitektur sampah', {});
    await write((tx) => tree.trash(tx, trashed));

    const alphaTagId = (await uow.read(scope(), (tx) => tags.forEntity(tx, inDefault)))[0]?.id;
    expect(alphaTagId).toBeDefined();

    const allHits = ids(await fulltext('arsitektur'));
    expect(allHits).toEqual(expect.arrayContaining([inDefault, inOther, partItem]));
    expect(allHits).not.toContain(inArchived);
    expect(allHits).not.toContain(trashed);

    expect(ids(await fulltext('arsitektur', { filters: { spaceIds: [archivedSpace] } }))).toEqual([inArchived]);
    expect(ids(await fulltext('arsitektur', { filters: { spaceIds: [otherSpace] } }))).toEqual([inOther]);
    expect(ids(await fulltext('arsitektur', { filters: { noteTypeIds: [noteTypeA] } }))).toEqual([inDefault]);
    expect(ids(await fulltext('arsitektur', { filters: { tagIds: [alphaTagId ?? ''] } }))).toEqual([inDefault]);

    expect(ids(await fulltext('arsitektur', { scope: [PART] }))).toEqual([partItem]);
    await expect(fulltext('arsitektur', { scope: ['unknown.kind'] })).rejects.toMatchObject({ code: 'unknown_scope' });

    expect(ids(await fulltext('arsitektur', { filters: { from: '2026-11-26', to: '2026-11-26' } }))).toEqual(
      expect.arrayContaining([inDefault, partItem]),
    );
    expect(ids(await fulltext('arsitektur', { filters: { from: '2026-11-26', to: '2026-11-26' } }))).not.toContain(inOther);
    expect(ids(await fulltext('arsitektur', { filters: { from: '2026-11-25', to: '2026-11-25' } }))).toEqual([inOther]);
    await expect(fulltext('arsitektur', { filters: { from: '2026-11-27', to: '2026-11-26' } })).rejects.toMatchObject({
      code: 'invalid_date_range',
    });
  });

  it('handles modifier letters that unaccent turns into tsquery punctuation across all strategies', async () => {
    await createItem('Hawaiʻi catatan', { body: 'uji unaccent' });
    await embedAll();
    const tricky = 'Hawaiʻi ŉ ʹa ʺb ˆc ˈd ːe ˋf ʽg';
    await expect(fulltext(tricky)).resolves.toBeInstanceOf(Array);
    await expect(fuzzy(tricky)).resolves.toBeInstanceOf(Array);
    await expect(semantic(tricky)).resolves.toBeInstanceOf(Array);
  });

  it('the semantic query uses the hnsw index', async () => {
    // At 2,000 short rows Postgres prefers Seq Scan over HNSW (ef_search=100, LIMIT 200); 4,000 pushes Seq Scan above HNSW.
    await insertRandomChunks(4_000);
    const plan = await explainSemantic('rollback');
    expect(JSON.stringify(plan)).toContain('search_chunks_embedding_idx');
  });
});

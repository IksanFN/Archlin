import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { ContextSource, ContextSubject, RelatedItem, WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSpaceService, createTreeService } from '../entities';
import { createEventPublisher } from '../events';
import { createLinkService } from '../links';
import { PLATFORM_EVENTS } from '../platform-events';
import { applySemanticSession } from '../search/strategies';
import { createSearchIndexer } from '../search';
import { createBacklinkSource } from './sources/backlink';
import { createSimilarSource, SIMILAR_CHUNK_CANDIDATES, similarSql } from './sources/similar';

const GENERATION = 'fake@1/fp32/c1';
const clock = new FakeClock(new Date('2026-12-11T01:00:00.000Z'));
// Without platform handlers, so the documents and chunks here are exactly the ones a test writes.
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS);
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const links = createLinkService({ registry, ids: systemIds, clock });
const indexer = createSearchIndexer({ registry, clock });

let urls: TestDbUrls;
let ownerA: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let spaceId: string;

const write = <T>(work: (tx: WriteTx) => Promise<T>) => uow.write(issueOwnerScope(ownerA), work);

const page = async (title: string, inSpace = spaceId): Promise<string> =>
  write(async (tx) => {
    const node = await tree.create(tx, {
      kind: 'fixture.item',
      spaceId: inSpace,
      parentId: null,
      title,
      icon: null,
      placement: 'last',
    });
    await indexer.index(tx, node.id);
    return node.id;
  });

const link = (sourceId: string, ...targetIds: string[]) =>
  write((tx) =>
    links.sync(tx, {
      sourceId,
      spaceId,
      refs: targetIds.map((targetId) => ({ targetId, targetTitle: 'tautan', kind: 'wikilink', snippet: '' })),
    }),
  );

// A unit vector in the first plane, so the cosine between two of them is the cosine of the angle between them.
const vectorAt = (radians: number): string => `[${Math.cos(radians)},${Math.sin(radians)}${',0'.repeat(382)}]`;
// The vector whose similarity to the angle-zero subject is exactly this.
const similarity = (value: number): string => vectorAt(Math.acos(value));

const chunks = (entityId: string, vectors: readonly string[], generation = GENERATION) =>
  write(async (tx) => {
    for (const [index, vector] of vectors.entries()) {
      await sql`insert into public.search_chunks
                  (owner_id, entity_id, model_key, chunk_index, heading_path, text, input_hash, embedding, created_at)
                values (${ownerA}, ${entityId}, ${generation}, ${index}, '', 'isi', repeat('a', 64), ${vector}::vector,
                        ${clock.now()})`.execute(sqlFor(tx));
    }
  });

const pageAt = async (title: string, value: number): Promise<string> => {
  const id = await page(title);
  await chunks(id, [similarity(value)]);
  return id;
};

const subjectOf = (id: string | null): ContextSubject => ({
  entity: id === null ? null : { id, kind: 'fixture.item' },
  title: '',
  text: '',
  tagIds: [],
  spaceId: id === null ? null : spaceId,
});

const run = (source: ContextSource, id: string | null): Promise<RelatedItem[]> =>
  uow.read(issueOwnerScope(ownerA), (tx) => source.related(subjectOf(id), tx));

const backlink = createBacklinkSource();
const similar = (threshold = 0.8, modelKey: string | null = 'fake@1/fp32') =>
  createSimilarSource({ provider: { modelKey }, settings: { similarThreshold: threshold }, kinds: registry });
const idsOf = (items: readonly RelatedItem[]) => items.map((item) => item.entityId);

const asMigrator = async (statement: string, values: unknown[] = []): Promise<void> => {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    await client.query(statement, values);
  } finally {
    await client.end();
  }
};

beforeAll(async () => {
  ({ urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'context-sources-test', max: 4 });
  uow = createOwnerUnitOfWork(db);
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  await asMigrator('DELETE FROM public.entities');
  await asMigrator('DELETE FROM public.spaces');
  spaceId = (await write((tx) => spaces.create(tx, { name: 'Utama', icon: null }))).id;
});

describe('backlink source', () => {
  it('lists pages that link here and pages linked from here once each, without trashed pages or the page itself', async () => {
    const open = await page('Dibuka');
    const inbound = await page('Menautkan');
    const outbound = await page('Ditautkan');
    const both = await page('Dua arah');
    const trashedIn = await page('Terbuang masuk');
    const trashedOut = await page('Terbuang keluar');
    await link(inbound, open, open);
    await link(trashedIn, open);
    await link(both, open);
    await link(open, outbound, outbound, both, trashedOut, open);
    await write(async (tx) => {
      await tree.trash(tx, trashedIn);
      await tree.trash(tx, trashedOut);
    });

    const found = await run(backlink, open);

    expect(found.map((item) => `${item.reason} ${item.entityId}`).sort()).toEqual(
      [
        `Menautkan ke sini ${inbound}`,
        `Menautkan ke sini ${both}`,
        `Ditautkan dari sini ${outbound}`,
        `Ditautkan dari sini ${both}`,
      ].sort(),
    );
    expect(found.every((item) => item.score === 2 && item.severity === 'info')).toBe(true);
  });

  it('returns nothing for a text-only subject', async () => {
    const target = await page('Ditautkan');
    await link(await page('Menautkan'), target);
    expect(await run(backlink, null)).toEqual([]);
  });
});

describe('similar source', () => {
  it('returns pages whose mean chunk is close, best score per page, at most five, at or above the threshold', async () => {
    const open = await page('Dibuka');
    // Two chunks 60 degrees either side: only their mean points at angle zero.
    await chunks(open, [vectorAt(Math.PI / 3), vectorAt(-Math.PI / 3)]);
    const first = await pageAt('a', 0.99);
    const twoChunks = await page('b');
    await chunks(twoChunks, [similarity(0.5), similarity(0.98)]);
    const third = await pageAt('c', 0.97);
    const fourth = await pageAt('d', 0.95);
    const fifth = await pageAt('e', 0.93);
    await pageAt('f', 0.91);
    await pageAt('g', 0.79);

    const found = await run(similar(), open);

    expect(idsOf(found)).toEqual([first, twoChunks, third, fourth, fifth]);
    expect(found[1]).toMatchObject({ reason: 'Mirip secara makna', severity: 'info' });
    expect(found[1]?.score).toBeCloseTo(0.98, 5);
    expect(idsOf(await run(similar(0.96), open))).toEqual([first, twoChunks, third]);
  });

  it('leaves out pages linked either way, pages in the Trash, and chunks of another model generation', async () => {
    const open = await pageAt('Dibuka', 1);
    const kept = await pageAt('Tetap', 0.9);
    const linkedTo = await pageAt('Ditautkan', 0.99);
    const linkedFrom = await pageAt('Menautkan', 0.99);
    const trashed = await pageAt('Terbuang', 0.99);
    const old = await page('Model lama');
    await chunks(old, [similarity(0.99)], 'old@1/fp32/c1');
    await link(open, linkedTo);
    await link(linkedFrom, open);
    await write((tx) => tree.trash(tx, trashed));

    expect(idsOf(await run(similar(), open))).toEqual([kept]);
  });

  it('lists only pages in live spaces, never parts such as attachments', async () => {
    const open = await pageAt('Dibuka', 1);
    const kept = await pageAt('Tetap', 0.9);
    const archived = (await write((tx) => spaces.create(tx, { name: 'Arsip', icon: null }))).id;
    const shelved = await page('Disimpan', archived);
    await chunks(shelved, [similarity(0.99)]);
    await write((tx) => spaces.archive(tx, archived));
    const part = await write(
      async (tx) =>
        (
          await tree.create(tx, {
            kind: 'fixture.part',
            spaceId,
            parentId: open,
            title: 'a.pdf',
            icon: null,
            placement: 'last',
          })
        ).id,
    );
    await write(async (tx) => {
      await sql`insert into public.search_documents
                  (owner_id, entity_id, kind, title, aliases_text, context_text, body_text, body_truncated, summary,
                   facets, text_hash, doc_hash, indexed_at, embed_requested_at)
                select owner_id, ${part}, 'fixture.part', 'a.pdf', aliases_text, context_text, body_text, body_truncated,
                       summary, facets, text_hash, doc_hash, indexed_at, embed_requested_at
                from public.search_documents where entity_id = ${open}`.execute(sqlFor(tx));
    });
    await chunks(part, [similarity(1)]);

    expect(idsOf(await run(similar(), open))).toEqual([kept]);
  });

  it('returns nothing without chunks for the page or with the model off', async () => {
    const bare = await page('Tanpa chunk');
    const open = await pageAt('Dibuka', 1);
    await pageAt('Mirip', 0.99);

    expect(await run(similar(), bare)).toEqual([]);
    expect(await run(similar(0.8, null), open)).toEqual([]);
    expect(await run(similar(), null)).toEqual([]);
  });

  it('the nearest-chunk query can use the HNSW index', async () => {
    const open = await pageAt('Dibuka', 1);
    for (let index = 0; index < 40; index += 1) {
      const other = await page(`Halaman ${index}`);
      await asMigrator(
        `INSERT INTO public.search_chunks
           (owner_id, entity_id, model_key, chunk_index, heading_path, text, input_hash, embedding, created_at)
         SELECT $1, $2, $3, n, '', 'isi', repeat('a', 64),
                (SELECT array_agg(random() - 0.5) FROM generate_series(1, 384 + n * 0))::vector, now()
         FROM generate_series(0, 99) AS n`,
        [ownerA, other, GENERATION],
      );
    }
    await asMigrator('ANALYZE');

    const plan = await uow.read(issueOwnerScope(ownerA), async (tx) => {
      const db = sqlFor(tx);
      await applySemanticSession(db);
      const query = similarSql({
        entityId: open,
        generation: GENERATION,
        kinds: registry.treeableKinds,
        threshold: 0.8,
        limit: SIMILAR_CHUNK_CANDIDATES,
      });
      const { rows } = await sql<{ 'QUERY PLAN': unknown }>`explain (format json) ${query}`.execute(db);
      return JSON.stringify(rows[0]?.['QUERY PLAN']);
    });

    expect(plan).toContain('search_chunks_embedding_idx');
    // A page the worker has not embedded yet runs the same index scan with a null vector.
    expect(await run(similar(), await page('Belum di-embed'))).toEqual([]);
  });
});

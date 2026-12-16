import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { ReadTx, WriteTx } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import {
  applySemanticSession,
  createBlobService,
  createE5LocalEmbeddingProvider,
  createEventPublisher,
  createLinkService,
  createReviewScheduleService,
  createSearchEmbeddingTask,
  createSearchIndexer,
  createSpaceService,
  createTagService,
  createTreeService,
  EMBED_DEBOUNCE_MS,
  embeddingGeneration,
  parseModelManifest,
  PLATFORM_EVENTS,
  platformHandlers,
  SIMILAR_CHUNK_CANDIDATES,
  similarSql,
  verifyModelFiles,
} from '@archlin/platform/server';
import type { EmbeddingProvider, SearchDatabase } from '@archlin/platform/server';
import { SIMILAR_LIMIT } from '@archlin/platform/contracts';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import { createInMemoryStorage, FakeClock, noopLogger } from '@archlin/testing/fakes';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { knowledgeMigrations } from '../../migrations';
import { createKnowledgeApi } from '../api';
import { createKnowledgeModule } from '../module';
import type { KnowledgeDatabase } from '../schema';
import { seedSystemNoteTypes } from '../seed';
import { GOLDEN_NOTES } from './golden-corpus';
import { GOLDEN_SPACES } from './golden-schema';

const ROOT = new URL('../../../../../../', import.meta.url);
const MODELS_DIR = process.env.ARCHLIN_MODELS_DIR ?? fileURLToPath(new URL('models/cache', ROOT));
const MANIFEST_URL = new URL('models/multilingual-e5-small.json', ROOT);
const REPORT_DIR = fileURLToPath(new URL('test-results/', ROOT));
const NOW = new Date('2026-12-11T08:00:00.000Z');

const clock = new FakeClock(NOW);
const registry = buildRegistry([createKnowledgeModule({ ids: systemIds })], PLATFORM_EVENTS, platformHandlers({ clock }));
const indexer = createSearchIndexer({ registry, clock });
const publisher = createEventPublisher({ registry, ids: systemIds, clock });
const spaces = createSpaceService({ registry, ids: systemIds, clock });
const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
const api = createKnowledgeApi({
  tree,
  tags: createTagService({ tree, ids: systemIds, clock }),
  links: createLinkService({ registry, ids: systemIds, clock }),
  blobs: createBlobService({ registry, files: createInMemoryStorage(clock), clock }),
  search: indexer,
  publisher,
  schedules: createReviewScheduleService({ clock, ids: systemIds }),
  clock,
  ids: systemIds,
});

let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let provider: EmbeddingProvider;
let owner: string;
const noteIdOf = new Map<string, string>();

const write = <T>(work: (tx: WriteTx) => Promise<T>) => uow.write(issueOwnerScope(owner), work);
const read = <T>(work: (tx: ReadTx) => Promise<T>) => uow.read(issueOwnerScope(owner), work);

// Notes go through the knowledge API, so their chunks are built exactly as in the app.
async function seed(): Promise<void> {
  await write((tx) => seedSystemNoteTypes(sqlFor<KnowledgeDatabase>(tx), owner, systemIds, NOW));
  const types = await read((tx) => sqlFor<KnowledgeDatabase>(tx).selectFrom('kb_note_types').select(['id', 'key']).execute());
  const typeIdOf = new Map(types.map((row) => [row.key, row.id]));
  const spaceIdOf = new Map<string, string>();
  for (const name of GOLDEN_SPACES) {
    spaceIdOf.set(name, (await write((tx) => spaces.create(tx, { name, icon: null }))).id);
  }
  for (const note of GOLDEN_NOTES) {
    const spaceId = spaceIdOf.get(note.space);
    const noteTypeId = typeIdOf.get(note.type);
    if (spaceId === undefined || noteTypeId === undefined) throw new Error(`unknown space or type for ${note.id}`);
    const { entityId } = await write((tx) =>
      api.pages.createPage(tx, { spaceId, parentId: null, noteTypeId, placement: 'last', title: note.title }),
    );
    const view = await read((tx) => api.pages.getPage(tx, entityId));
    await write((tx) =>
      api.pages.savePage(tx, {
        entityId,
        baseVersion: view.version,
        title: view.title,
        content: {
          type: 'doc',
          content: note.body.split('\n\n').map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
        },
        context: {
          summary: note.summary ?? null,
          whenToUse: note.whenToUse ?? null,
          source: note.source ?? null,
          aliases: note.aliases ?? [],
        },
        properties: note.properties ?? {},
      }),
    );
    noteIdOf.set(entityId, note.id);
  }
}

async function embedAll(): Promise<void> {
  const task = createSearchEmbeddingTask({ uow, registry, indexer, provider, clock, logger: noopLogger });
  clock.advance(EMBED_DEBOUNCE_MS);
  const signal = new AbortController().signal;
  for (let round = 0; round < 100; round += 1) {
    const pending = await read(async (tx) => {
      const { rows } = await sql<{ count: number }>`
        select count(*)::int as count from search_documents
        where embedded_seq < embed_seq and embed_error is null`.execute(sqlFor<SearchDatabase>(tx));
      return rows[0]?.count ?? 0;
    });
    if (pending === 0) return;
    await task.run(issueOwnerScope(owner), signal);
  }
  throw new Error('embedding did not settle');
}

const quantile = (sorted: readonly number[], fraction: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? Number.NaN;

beforeAll(async () => {
  const manifest = parseModelManifest(JSON.parse(await readFile(MANIFEST_URL, 'utf8')));
  await verifyModelFiles(MODELS_DIR, manifest).catch(() => {
    throw new Error('Run node scripts/fetch-model.mjs before this test');
  });
  const created = await createTwoOwnerDatabase({ extraSets: [knowledgeMigrations] });
  owner = created.ownerA;
  db = createDatabase({ connectionString: created.urls.app, applicationName: 'context-similar-report', max: 4 });
  uow = createOwnerUnitOfWork(db);
  provider = createE5LocalEmbeddingProvider({ manifest, modelsDir: MODELS_DIR, logger: noopLogger });
  await provider.warmUp();
  await seed();
  await embedAll();
});

afterAll(async () => {
  await db?.destroy();
});

describe('similar threshold report', () => {
  it('reports the five nearest golden notes of every golden note by mean chunk similarity', async () => {
    const modelKey = provider.modelKey;
    if (modelKey === null) throw new Error('the model did not load');
    const titleOf = new Map(GOLDEN_NOTES.map((note) => [note.id, note.title]));
    const label = (id: string) => `${id} ${titleOf.get(id) ?? ''}`;
    const rows: string[] = [];
    const ranks: number[][] = Array.from({ length: SIMILAR_LIMIT }, () => []);

    for (const [entityId, noteId] of noteIdOf) {
      const nearest = await read(async (tx) => {
        const db = sqlFor(tx);
        await applySemanticSession(db);
        // No threshold: the report is what the threshold gets chosen from.
        const query = similarSql({
          entityId,
          generation: embeddingGeneration(modelKey),
          kinds: ['kb.page'],
          threshold: -1,
          limit: SIMILAR_LIMIT,
        });
        return (await query.execute(db)).rows;
      });
      nearest.forEach((row, index) => ranks[index]?.push(row.score));
      const cells = nearest.map((row) => `${row.score.toFixed(3)} ${label(noteIdOf.get(row.entity_id) ?? '?')}`);
      rows.push(`| ${label(noteId)} | ${cells.join(' | ')} |`);
    }

    const spread = ranks.map((scores, index) => {
      const sorted = [...scores].sort((a, b) => a - b);
      const stats = [sorted[0] ?? Number.NaN, quantile(sorted, 0.5), quantile(sorted, 0.9)];
      return `| ${index + 1} | ${stats.map((value) => value.toFixed(3)).join(' | ')} |`;
    });
    const thresholds = [0.8, 0.82, 0.84, 0.86, 0.88, 0.9].map((threshold) => {
      const first = (ranks[0] ?? []).filter((score) => score >= threshold).length;
      const listed = ranks.flat().filter((score) => score >= threshold).length;
      return `| ${threshold.toFixed(2)} | ${first} | ${(listed / noteIdOf.size).toFixed(2)} |`;
    });
    const report = [
      `Model ${modelKey}, ${noteIdOf.size} golden notes, ${SIMILAR_CHUNK_CANDIDATES} chunk candidates.`,
      '',
      `| Note | ${ranks.map((_, index) => `${index + 1}`).join(' | ')} |`,
      `|---|${'---|'.repeat(SIMILAR_LIMIT)}`,
      ...rows,
      '',
      '| Rank | Min | Median | p90 |',
      '|---|---|---|---|',
      ...spread,
      '',
      '| Threshold | Notes with any similar note | Similar notes listed per note |',
      '|---|---|---|',
      ...thresholds,
      '',
    ].join('\n');

    await mkdir(REPORT_DIR, { recursive: true });
    await writeFile(join(REPORT_DIR, 'context-similar.md'), report);
    console.log(report);
    expect(rows).toHaveLength(GOLDEN_NOTES.length);
    expect(ranks[0]).toHaveLength(GOLDEN_NOTES.length);
  });
});

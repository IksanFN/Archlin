import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { buildRegistry, systemIds } from '@archlin/kernel';
import type { Logger } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { createTwoOwnerDatabase } from '@archlin/testing/db';
import type { TestDbUrls } from '@archlin/testing/db';
import { FakeClock, noopLogger } from '@archlin/testing/fakes';
import { fixtureMigrations, fixtureModule } from '@archlin/testing/fixture-module';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { searchSettings as configuredSettings } from '../../../../../archlin.config';
import { searchInputSchema } from '../../contracts';
import type { SearchStrategyId } from '../../contracts';
import { createSpaceService, PLATFORM_EVENTS } from '..';
import { embeddingGeneration } from './chunker';
import { createE5LocalEmbeddingProvider, parseModelManifest, verifyModelFiles } from './embedding';
import type { EmbeddingProvider } from './embedding';
import { platformHandlers } from './index-handlers';
import { candidateFilter, resolveFilters } from './filters';
import { parseQuery, toTsQueries } from './query-parser';
import { createSearchService } from './search-service';
import type { SearchService } from './search-service';
import type { SearchSettings } from './settings';
import { HEADLINE_OPTIONS } from './snippet';
import { applySemanticSession, HEADLINE_INPUT_MAX_CHARS, semanticSql, STRATEGY_CANDIDATES } from './strategies';

const ROOT = new URL('../../../../../', import.meta.url);
const MODELS_DIR = process.env.ARCHLIN_MODELS_DIR ?? fileURLToPath(new URL('models/cache', ROOT));
const MANIFEST_URL = new URL('models/multilingual-e5-small.json', ROOT);
const REPORT_DIR = fileURLToPath(new URL('test-results/', ROOT));

const NOW = new Date('2026-12-03T08:00:00.000Z');
const DOCUMENT_COUNT = 10_000;
const CHUNKS_PER_DOCUMENT = 5;
const EXPECTED_CHUNKS = DOCUMENT_COUNT * CHUNKS_PER_DOCUMENT;
const VOCAB_SIZE = 2_000;
const BODY_WORDS = 300;
const VOCAB_QUERY_COUNT = 40;
const WARMUP_RUNS = 10;
const MEASURED_RUNS = 100;
const RELATED_CAPTURES = 20;
const RELATED_RUNS = 60;
const P95_BUDGET_MS = 300;
// A shared dev laptop measures its own load, not the server; the budget is enforced only where it means something.
const ENFORCE_BUDGET = process.env.SEARCH_PERF_ENFORCE === '1';

// Copied from the knowledge module golden set because platform tests cannot import module packages.
const GOLDEN_SEMANTIC_QUERIES: readonly string[] = [
  'cara naikin server ke production',
  'cara balikin db kalau migrasi gagal',
  'antrean job tidak diproses',
  'penyimpanan server hampir habis',
  'bagaimana menagih pembayaran klien yang telat',
  'how to restore an encrypted backup',
  'change the database password',
  'year end deployment freeze',
  'batasi jumlah request per IP',
  'new developer first day checklist',
];

type QueryMode = 'vocab_1w' | 'vocab_2w' | 'vocab_3w' | 'vocab_4w' | 'golden_semantic';

interface QueryCase {
  readonly q: string;
  readonly mode: QueryMode;
}

interface LatencySummary {
  runs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  degradedRuns: number;
}

interface RunRecord {
  q: string;
  mode: QueryMode;
  durationMs: number;
  hits: number;
  degraded: SearchStrategyId[];
}

const vocabWord = (index: number): string =>
  createHash('md5').update(`w${index}`).digest('hex').slice(0, 6);

function buildQueryPool(): QueryCase[] {
  const modes: readonly QueryMode[] = ['vocab_1w', 'vocab_2w', 'vocab_3w', 'vocab_4w'];
  const vocabQueries: QueryCase[] = [];
  for (let i = 0; i < VOCAB_QUERY_COUNT; i += 1) {
    const wordCount = (i % 4) + 1;
    const words: string[] = [];
    for (let w = 0; w < wordCount; w += 1) {
      words.push(vocabWord((i * 47 + w * 251) % VOCAB_SIZE));
    }
    const mode = modes[wordCount - 1];
    if (mode === undefined) throw new Error('invalid word count');
    vocabQueries.push({ q: words.join(' '), mode });
  }
  const semanticQueries: QueryCase[] = GOLDEN_SEMANTIC_QUERIES.map((q) => ({ q, mode: 'golden_semantic' }));
  return [...vocabQueries, ...semanticQueries];
}

const roundMs = (value: number): number => Math.round(value * 100) / 100;

function percentile(sorted: readonly number[], p: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? Number.NaN;
}

function summarize(records: readonly RunRecord[]): LatencySummary {
  const sorted = records.map((r) => r.durationMs).sort((a, b) => a - b);
  return {
    runs: records.length,
    p50Ms: roundMs(percentile(sorted, 0.5)),
    p95Ms: roundMs(percentile(sorted, 0.95)),
    maxMs: roundMs(sorted[sorted.length - 1] ?? Number.NaN),
    degradedRuns: records.filter((r) => r.degraded.length > 0).length,
  };
}

function machineDescription(): string {
  const cpuList = cpus();
  const model = (cpuList[0]?.model ?? 'unknown CPU').trim();
  const ramGb = Math.round((totalmem() / 1024 ** 3) * 10) / 10;
  return `Windows dev + Postgres Testcontainers on Podman (${model}, ${cpuList.length} threads, ${ramGb} GB RAM)`;
}

const degradations = new Map<string, number>();
const tallyLogger: Logger = {
  ...noopLogger,
  warn: (fields) => {
    const { strategy, errorCode } = fields as { strategy?: unknown; errorCode?: unknown };
    const key = `${String(strategy)}:${String(errorCode)}`;
    degradations.set(key, (degradations.get(key) ?? 0) + 1);
  },
};

const clock = new FakeClock(NOW);
const registry = buildRegistry([fixtureModule], PLATFORM_EVENTS, platformHandlers({ clock }));
const spaces = createSpaceService({ registry, ids: systemIds, clock });

let urls: TestDbUrls;
let ownerA: string;
let db: ReturnType<typeof createDatabase>;
let uow: ReturnType<typeof createOwnerUnitOfWork>;
let provider: EmbeddingProvider;
let service: SearchService;
let datasetBuildMs = 0;

async function withMigrator(work: (client: pg.Client) => Promise<void>): Promise<void> {
  const client = new pg.Client({ connectionString: urls.migrator });
  await client.connect();
  try {
    await work(client);
  } finally {
    await client.end();
  }
}

async function seedDataset(owner: string, generation: string): Promise<void> {
  const scope = issueOwnerScope(owner);
  await uow.write(scope, async (tx) => {
    const dbTx = sqlFor(tx);
    const owned = ownerOf(tx);
    await sql`select setseed(0.42)`.execute(dbTx);
    const space = await spaces.create(tx, { name: 'Perf', icon: null });

    await sql`
      with vocab as (
        select array_agg(substr(md5('w' || j::text), 1, 6) order by j) as w
        from generate_series(0, ${VOCAB_SIZE - 1}) as j
      )
      insert into public.entities (
        id, owner_id, kind, space_id, parent_id, position, title, icon,
        is_starred, last_viewed_at, view_count, revision, created_at, updated_at
      )
      select
        md5('perf-entity-' || i::text)::uuid,
        ${owned}::uuid,
        'fixture.item',
        ${space.id}::uuid,
        null,
        'p' || lpad(i::text, 6, '0'),
        v.w[1 + ((i * 7919) % ${VOCAB_SIZE})] || ' ' ||
          v.w[1 + ((i * 7919 + 104729) % ${VOCAB_SIZE})] || ' ' ||
          v.w[1 + ((i * 7919 + 2 * 104729) % ${VOCAB_SIZE})],
        null,
        false,
        null,
        0,
        1,
        ${NOW}::timestamptz - ((${DOCUMENT_COUNT} - i) * interval '1 minute'),
        ${NOW}::timestamptz - ((${DOCUMENT_COUNT} - i) * interval '1 minute')
      from vocab v
      cross join generate_series(1, ${DOCUMENT_COUNT}) as i`.execute(dbTx);

    await sql`
      with vocab as (
        select array_agg(substr(md5('w' || j::text), 1, 6) order by j) as w
        from generate_series(0, ${VOCAB_SIZE - 1}) as j
      )
      insert into public.fixture_item_texts (owner_id, entity_id, aliases, body)
      select
        ${owned}::uuid,
        md5('perf-entity-' || i::text)::uuid,
        '{}'::text[],
        (
          select string_agg(v.w[1 + ((i * 7919 + k * 104729) % ${VOCAB_SIZE})], ' ' order by k)
          from generate_series(0, ${BODY_WORDS - 1}) as k
        )
      from vocab v
      cross join generate_series(1, ${DOCUMENT_COUNT}) as i`.execute(dbTx);

    await sql`
      insert into public.search_documents (
        owner_id, entity_id, kind, title, aliases_text, context_text, body_text,
        body_truncated, summary, facets, text_hash, doc_hash,
        indexed_at, embed_seq, embedded_seq, embed_requested_at, embed_generation
      )
      select
        e.owner_id,
        e.id,
        e.kind,
        e.title,
        '',
        '',
        t.body,
        false,
        null,
        '{"noteTypeId":null,"tagIds":[]}'::jsonb,
        encode(sha256(convert_to(e.title || E'\n' || t.body, 'UTF8')), 'hex'),
        encode(sha256(convert_to(e.title || E'\n' || t.body, 'UTF8')), 'hex'),
        ${NOW}::timestamptz,
        1,
        1,
        ${NOW}::timestamptz,
        ${generation}
      from public.entities e
      inner join public.fixture_item_texts t on t.owner_id = e.owner_id and t.entity_id = e.id
      where e.kind = 'fixture.item'`.execute(dbTx);

    // Correlating the subquery with outer columns prevents Postgres from hoisting random() into a single InitPlan vector.
    await sql`
      insert into public.search_chunks (
        owner_id, entity_id, model_key, chunk_index, heading_path, text,
        input_hash, embedding, created_at
      )
      select
        d.owner_id,
        d.entity_id,
        ${generation},
        c.chunk_index,
        '',
        substr(d.body_text, c.chunk_index * 420 + 1, 420),
        encode(sha256(convert_to(d.entity_id::text || ':' || c.chunk_index::text, 'UTF8')), 'hex'),
        l2_normalize(
          array(
            select (random() - 0.5) + (c.chunk_index * 0) + (octet_length(d.title) * 0)
            from generate_series(1, 384)
          )::vector
        ),
        ${NOW}::timestamptz
      from public.search_documents d
      cross join generate_series(0, ${CHUNKS_PER_DOCUMENT - 1}) as c(chunk_index)`.execute(dbTx);
  });
}

beforeAll(async () => {
  const raw: unknown = JSON.parse(await readFile(MANIFEST_URL, 'utf8'));
  const manifest = parseModelManifest(raw);
  const verified = await verifyModelFiles(join(MODELS_DIR, ...manifest.repo.split('/')), manifest);
  if (!verified.ok) throw new Error('Run node scripts/fetch-model.mjs first');

  ({ urls, ownerA } = await createTwoOwnerDatabase({ extraSets: [fixtureMigrations] }));
  db = createDatabase({ connectionString: urls.app, applicationName: 'search-perf-test', max: 4 });
  uow = createOwnerUnitOfWork(db);

  provider = createE5LocalEmbeddingProvider({ modelsDir: MODELS_DIR, manifest, logger: noopLogger });
  await provider.warmUp();
  if (provider.status() !== 'ready' || provider.modelKey === null) {
    throw new Error('the embedding model did not load');
  }

  const generation = embeddingGeneration(provider.modelKey);
  const started = performance.now();
  // Building HNSW after the 50k bulk insert produces the same migration index in memory instead of timing out on per-row updates.
  await withMigrator(async (client) => {
    await client.query('DROP INDEX public.search_chunks_embedding_idx');
  });
  await seedDataset(ownerA, generation);
  await withMigrator(async (client) => {
    // Container /dev/shm defaults to 64 MB, so parallel workers fail to allocate shared memory for HNSW; keep the build in backend memory.
    await client.query('SET max_parallel_maintenance_workers = 0');
    await client.query("SET maintenance_work_mem = '256MB'");
    await client.query(
      'CREATE INDEX search_chunks_embedding_idx ON public.search_chunks USING hnsw (embedding vector_cosine_ops)',
    );
    await client.query('ANALYZE');
  });
  datasetBuildMs = roundMs(performance.now() - started);

  // Lowering semanticThreshold to 0 keeps the full semantic, fusion and hydration path active on random unit vectors.
  const settings: SearchSettings = { ...configuredSettings, semanticThreshold: 0 };
  service = createSearchService({ uow, registry, provider, settings, clock, ids: systemIds, logger: tallyLogger });
});

afterAll(async () => {
  await db.destroy();
});

describe('search performance on 10k pages and 50k chunks', () => {
  it('measures p95 against the 300ms budget with zero degraded runs', async () => {
    const scope = issueOwnerScope(ownerA);
    const counts = await uow.read(scope, async (tx) => {
      const dbTx = sqlFor(tx);
      const docs = await sql<{ n: number }>`select count(*)::int as n from public.search_documents`.execute(dbTx);
      const chunks = await sql<{ n: number }>`select count(*)::int as n from public.search_chunks`.execute(dbTx);
      const distinctVecs = await sql<{ n: number }>`
        select count(distinct embedding::text)::int as n
        from (select embedding from public.search_chunks limit 20) sample`.execute(dbTx);
      return {
        documents: docs.rows[0]?.n ?? 0,
        chunks: chunks.rows[0]?.n ?? 0,
        distinctSample: distinctVecs.rows[0]?.n ?? 0,
      };
    });

    expect(counts.documents).toBe(DOCUMENT_COUNT);
    expect(counts.chunks).toBe(EXPECTED_CHUNKS);
    expect(counts.distinctSample).toBe(20);

    const pool = buildQueryPool();

    for (let i = 0; i < WARMUP_RUNS; i += 1) {
      const entry = pool[(i * 5) % pool.length];
      if (entry === undefined) throw new Error('missing warmup query');
      await service.search(scope, searchInputSchema.parse({ q: entry.q, scope: 'all', filters: {} }));
    }
    degradations.clear();

    const records: RunRecord[] = [];
    for (let i = 0; i < MEASURED_RUNS; i += 1) {
      const entry = pool[i % pool.length];
      if (entry === undefined) throw new Error('missing query');
      const input = searchInputSchema.parse({ q: entry.q, scope: 'all', filters: {} });
      const started = performance.now();
      const response = await service.search(scope, input);
      const durationMs = performance.now() - started;
      if (response.mode === 'empty') throw new Error(`query "${entry.q}" returned empty`);
      records.push({
        q: entry.q,
        mode: entry.mode,
        durationMs,
        hits: response.items.length,
        degraded: response.degraded,
      });
    }

    const overall = summarize(records);
    const modes: readonly QueryMode[] = ['vocab_1w', 'vocab_2w', 'vocab_3w', 'vocab_4w', 'golden_semantic'];
    const byMode: Record<QueryMode, LatencySummary> = {
      vocab_1w: summarize(records.filter((r) => r.mode === 'vocab_1w')),
      vocab_2w: summarize(records.filter((r) => r.mode === 'vocab_2w')),
      vocab_3w: summarize(records.filter((r) => r.mode === 'vocab_3w')),
      vocab_4w: summarize(records.filter((r) => r.mode === 'vocab_4w')),
      golden_semantic: summarize(records.filter((r) => r.mode === 'golden_semantic')),
    };

    const report = {
      machine: machineDescription(),
      dataset: { documents: counts.documents, chunks: counts.chunks },
      datasetBuildMs,
      runs: MEASURED_RUNS,
      warmups: WARMUP_RUNS,
      p50Ms: overall.p50Ms,
      p95Ms: overall.p95Ms,
      maxMs: overall.maxMs,
      degradedRuns: overall.degradedRuns,
      degradations: Object.fromEntries(degradations),
      byMode,
    };

    await mkdir(REPORT_DIR, { recursive: true });
    await writeFile(join(REPORT_DIR, 'search-perf.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    const slowest = [...records].sort((a, b) => b.durationMs - a.durationMs).slice(0, 5);
    console.log(`\nN3 perf (dataset build ${datasetBuildMs} ms):`, {
      p50Ms: overall.p50Ms,
      p95Ms: overall.p95Ms,
      maxMs: overall.maxMs,
      degradedRuns: overall.degradedRuns,
      degradations: Object.fromEntries(degradations),
    });
    console.table(modes.map((mode) => ({ mode, ...byMode[mode] })));
    console.table(
      slowest.map((r) => ({
        mode: r.mode,
        q: r.q,
        durationMs: roundMs(r.durationMs),
        hits: r.hits,
        degraded: r.degraded.join(','),
      })),
    );

    if (overall.degradedRuns > 0 || overall.p95Ms >= P95_BUDGET_MS) {
      const target = slowest[0]?.q;
      if (target !== undefined) {
        const parsed = parseQuery(target);
        const ts = toTsQueries(parsed);
        const filters = await uow.read(scope, (tx) => resolveFilters(tx, { scope: 'all', filters: {} }, registry));
        const embedStart = performance.now();
        const vector = await provider.embedQuery(parsed.text);
        const embedMs = roundMs(performance.now() - embedStart);
        const generation = embeddingGeneration(provider.modelKey ?? '');
        const plans = await uow.read(scope, async (tx) => {
          const dbTx = sqlFor(tx);
          const ft = ts.positive
            ? await sql<{ 'QUERY PLAN': string }>`
                explain (analyze, buffers)
                with q as (
                  select to_tsquery('simple', public.f_unaccent(${ts.positive})) as query
                ),
                ranked as materialized (
                  select
                    d.entity_id,
                    ts_rank_cd('{0.1,0.4,0.7,1.0}', d.tsv, q.query, 32)::double precision as score,
                    (d.aliases_text <> '' and to_tsvector('simple', public.f_unaccent(d.aliases_text)) @@ q.query) as alias,
                    d.body_text,
                    e.updated_at
                  from q
                  cross join public.search_documents d
                  inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
                  inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
                  where d.tsv @@ q.query
                    and ${candidateFilter(filters, ts)}
                  order by score desc, e.updated_at desc, d.entity_id asc
                  limit ${STRATEGY_CANDIDATES}
                )
                select
                  r.entity_id,
                  r.score,
                  r.alias,
                  ts_headline('simple', left(r.body_text, ${HEADLINE_INPUT_MAX_CHARS}), q.query, ${HEADLINE_OPTIONS}) as headline
                from ranked r
                cross join q
                order by r.score desc, r.updated_at desc, r.entity_id asc`.execute(dbTx)
            : { rows: [] };

          await sql`select set_config('pg_trgm.word_similarity_threshold', ${String(configuredSettings.fuzzyThreshold)}, true)`.execute(
            dbTx,
          );
          const fz = await sql<{ 'QUERY PLAN': string }>`
            explain (analyze, buffers)
            with q as (
              select lower(public.f_unaccent(${parsed.text})) as term
            )
            select
              d.entity_id,
              word_similarity(q.term, d.fuzzy_text)::double precision as score,
              coalesce(d.summary, left(d.body_text, 400)) as snippet_source
            from q
            cross join public.search_documents d
            inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
            inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
            where q.term <% d.fuzzy_text
              and ${candidateFilter(filters, ts)}
            order by score desc, e.updated_at desc, d.entity_id asc
            limit ${STRATEGY_CANDIDATES}`.execute(dbTx);

          await applySemanticSession(dbTx);
          const sm = await sql<{ 'QUERY PLAN': string }>`
            explain (analyze, buffers)
            ${semanticSql({ ts, filters }, vector, generation, 0)}`.execute(dbTx);

          return {
            fulltext: ft.rows.map((r) => r['QUERY PLAN']).join('\n'),
            fuzzy: fz.rows.map((r) => r['QUERY PLAN']).join('\n'),
            semantic: sm.rows.map((r) => r['QUERY PLAN']).join('\n'),
          };
        });
        console.log(`\nEXPLAIN for slowest query "${target}" (embedQuery ${embedMs} ms):`);
        console.log('\n--- fulltext ---\n' + plans.fulltext);
        console.log('\n--- fuzzy ---\n' + plans.fuzzy);
        console.log('\n--- semantic ---\n' + plans.semantic);
      }
    }

    if (!ENFORCE_BUDGET) {
      console.log(`\nReport only: p95 ${overall.p95Ms} ms, ${overall.degradedRuns} degraded. Set SEARCH_PERF_ENFORCE=1 on the target server to gate.`);
      return;
    }
    expect(overall.degradedRuns).toBe(0);
    expect(overall.p95Ms).toBeLessThan(P95_BUDGET_MS);
  });

  // Inbox suggestions send up to 1,000 characters; the spec sets no budget for them, so this only reports.
  it('reports related() latency for 1,000-character captures', async () => {
    const scope = issueOwnerScope(ownerA);
    const captures = Array.from({ length: RELATED_CAPTURES }, (_, c) =>
      Array.from({ length: 142 }, (_, w) => vocabWord((c * 389 + w * 17) % VOCAB_SIZE)).join(' '),
    );
    for (let i = 0; i < WARMUP_RUNS; i += 1) {
      await service.related(scope, { text: captures[i % captures.length] ?? '', kinds: ['fixture.item'], limit: 3 });
    }
    degradations.clear();

    const durations: number[] = [];
    let degradedRuns = 0;
    for (let i = 0; i < RELATED_RUNS; i += 1) {
      const started = performance.now();
      const result = await service.related(scope, { text: captures[i % captures.length] ?? '', kinds: ['fixture.item'], limit: 3 });
      durations.push(performance.now() - started);
      if (result.degraded.length > 0) degradedRuns += 1;
    }
    const sorted = [...durations].sort((a, b) => a - b);
    const report = {
      machine: machineDescription(),
      captureChars: captures[0]?.length,
      runs: RELATED_RUNS,
      p50Ms: roundMs(percentile(sorted, 0.5)),
      p95Ms: roundMs(percentile(sorted, 0.95)),
      maxMs: roundMs(sorted.at(-1) ?? Number.NaN),
      degradedRuns,
      degradations: Object.fromEntries(degradations),
    };
    await mkdir(REPORT_DIR, { recursive: true });
    await writeFile(join(REPORT_DIR, 'related-perf.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log('\nrelated() perf:', report);
    expect(durations).toHaveLength(RELATED_RUNS);
  });
});

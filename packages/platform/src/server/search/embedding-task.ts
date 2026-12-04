import { ownerOf, sqlFor } from '@archlin/db/scoped';
import type { ChunkSource, Clock, KindLookup, Logger, OwnerScope, OwnerUnitOfWork, WriteTx } from '@archlin/kernel';
import { sql } from 'kysely';
import type { EntitiesDatabase } from '../entities';
import type { PeriodicTask } from '../tasks';
import { chunkInputHash, chunkSource, embeddingGeneration } from './chunker';
import type { Chunk } from './chunker';
import type { EmbeddingProvider } from './embedding';
import type { SearchIndexer } from './indexer';
import type { SearchDatabase } from './schema';
import { stripControlChars } from './text-bounds';

export const EMBED_DEBOUNCE_MS = 5_000;
export const EMBED_TASK_INTERVAL_MS = 3_000;
export const EMBED_LEASE_MS = 120_000;
export const EMBED_MAX_ATTEMPTS = 5;
export const EMBED_ROUND_SIZE = 8;
// Caps the onnxruntime memory arena in the worker.
export const EMBED_BATCH = 4;

type EmbedDatabase = EntitiesDatabase & SearchDatabase;

interface Claim {
  entity_id: string;
  kind: string;
  embed_seq: string;
  embed_attempts: number;
}

interface Snapshot {
  source: ChunkSource;
  stored: ReadonlyMap<string, string>;
}

interface PreparedRow {
  chunk: Chunk;
  hash: string;
  vector: string;
}

interface Prepared {
  rows: readonly PreparedRow[];
  reused: number;
}

class InvalidEmbeddingError extends Error {
  override readonly name = 'InvalidEmbeddingError';
}

// Postgres rejects NUL, and the keyword side already drops the other controls, so both sides see the same text.
function cleanSource(source: ChunkSource): ChunkSource {
  return {
    title: stripControlChars(source.title),
    contextText: stripControlChars(source.contextText),
    sections: source.sections.map((section) => ({
      headingPath: stripControlChars(section.headingPath),
      text: stripControlChars(section.text),
    })),
  };
}

const vectorLiteral = (vector: readonly number[]): string => `[${vector.join(',')}]`;

function checkVectors(vectors: readonly (readonly number[])[], expected: number, dimensions: number): void {
  if (vectors.length !== expected) throw new InvalidEmbeddingError('provider returned a wrong number of vectors');
  for (const vector of vectors) {
    if (vector.length !== dimensions || !vector.every(Number.isFinite)) {
      throw new InvalidEmbeddingError('provider returned a malformed vector');
    }
  }
}

export function createSearchEmbeddingTask(deps: {
  uow: OwnerUnitOfWork;
  registry: KindLookup;
  indexer: SearchIndexer;
  provider: EmbeddingProvider;
  clock: Clock;
  logger: Logger;
}): PeriodicTask {
  const { uow, registry, indexer, provider, clock, logger } = deps;
  // A document of a kind no module provides any more has nothing to embed; it is left for that module to come back.
  const kinds = [...registry.searchableKinds];

  // Claiming commits before any work starts: no transaction or row lock is held while the model runs.
  async function claimNext(owner: OwnerScope, handled: readonly string[], lease: Date): Promise<Claim | null> {
    return uow.write(owner, async (tx) => {
      const now = clock.now();
      const dueBefore = new Date(now.getTime() - EMBED_DEBOUNCE_MS);
      // MATERIALIZED matters: inlined, the planner may rerun the LIMIT 1 subquery per row and one update would claim every row.
      const { rows } = await sql<Claim>`
        with picked as materialized (
          select d.entity_id from search_documents d
          inner join entities e on e.owner_id = d.owner_id and e.id = d.entity_id
          where d.embedded_seq < d.embed_seq
            and d.embed_error is null
            and d.embed_requested_at <= ${dueBefore}
            and (d.embed_lease_until is null or d.embed_lease_until < ${now})
            and e.deleted_at is null
            and d.kind = any(${kinds}::text[])
            and d.entity_id <> all(${[...handled]}::uuid[])
          order by d.embed_requested_at, d.entity_id
          limit 1
          for update of d skip locked
        )
        update search_documents d
        set embed_lease_until = ${lease}, embed_attempts = d.embed_attempts + 1
        from picked
        where d.entity_id = picked.entity_id
        returning d.entity_id, d.kind, d.embed_seq, d.embed_attempts`.execute(sqlFor<EmbedDatabase>(tx));
      return rows[0] ?? null;
    });
  }

  async function snapshot(owner: OwnerScope, claim: Claim, generation: string): Promise<Snapshot | null> {
    return uow.read(owner, async (tx) => {
      const searchProvider = registry.searchProviderFor(claim.kind);
      if (searchProvider === undefined) return null;
      const source = await searchProvider.toChunkSource(claim.entity_id, tx);
      if (source === null) return null;
      const { rows } = await sql<{ input_hash: string; embedding: string }>`
        select input_hash, embedding::text as embedding from search_chunks
        where entity_id = ${claim.entity_id} and model_key = ${generation}`.execute(sqlFor<EmbedDatabase>(tx));
      return { source, stored: new Map(rows.map((row) => [row.input_hash, row.embedding])) };
    });
  }

  // Equal inputs share one vector, and an input whose stored vector is still valid never reaches the model.
  async function prepare(snap: Snapshot, generation: string, signal: AbortSignal): Promise<Prepared | null> {
    const hashed = chunkSource(cleanSource(snap.source), provider).map((chunk) => ({
      chunk,
      hash: chunkInputHash(generation, chunk.input),
    }));
    const vectors = new Map(snap.stored);
    const missing = new Map<string, string>();
    for (const { chunk, hash } of hashed) {
      if (!vectors.has(hash)) missing.set(hash, chunk.input);
    }
    const reused = hashed.filter(({ hash }) => snap.stored.has(hash)).length;

    const entries = [...missing];
    for (let offset = 0; offset < entries.length; offset += EMBED_BATCH) {
      if (signal.aborted) return null;
      const batch = entries.slice(offset, offset + EMBED_BATCH);
      const embedded = await provider.embedPassages(batch.map(([, input]) => input));
      checkVectors(embedded, batch.length, provider.dimensions);
      batch.forEach(([hash], i) => {
        const vector = embedded[i];
        if (vector !== undefined) vectors.set(hash, vectorLiteral(vector));
      });
    }

    const rows = hashed.map(({ chunk, hash }) => {
      const vector = vectors.get(hash);
      if (vector === undefined) throw new InvalidEmbeddingError('a chunk has no vector');
      return { chunk, hash, vector };
    });
    return { rows, reused };
  }

  // Releases only a lease that is still ours; the retry waits for the next round.
  async function releaseIn(tx: WriteTx, claim: Claim, lease: Date, failed: boolean): Promise<void> {
    // The attempt count is read here, not taken from the claim: a newer revision resets it to zero.
    await sql`
      update search_documents
      set embed_lease_until = null,
          embed_error = case when ${failed} and embed_attempts >= ${EMBED_MAX_ATTEMPTS} then 'provider_failed' else embed_error end
      where entity_id = ${claim.entity_id} and embed_lease_until = ${lease}`.execute(sqlFor<EmbedDatabase>(tx));
  }

  async function release(owner: OwnerScope, claim: Claim, lease: Date, failed: boolean): Promise<void> {
    await uow.write(owner, (tx) => releaseIn(tx, claim, lease, failed));
  }

  // The indexer owns whether a document should exist, so a document whose source is gone goes through it. One the provider
  // still describes but cannot chunk counts as a failed attempt, which bounds its retries like any other failure.
  async function settleMissingSource(owner: OwnerScope, claim: Claim, lease: Date): Promise<'removed' | 'no_source'> {
    return uow.write(owner, async (tx) => {
      if ((await indexer.index(tx, claim.entity_id)) === 'removed') return 'removed';
      await releaseIn(tx, claim, lease, true);
      return 'no_source';
    });
  }

  // Compare-and-set on revision and lease: a result for an older revision, or for a claim another round took over, is dropped.
  async function store(
    owner: OwnerScope,
    claim: Claim,
    lease: Date,
    generation: string,
    rows: readonly PreparedRow[],
  ): Promise<'stored' | 'dropped'> {
    return uow.write(owner, async (tx) => {
      const db = sqlFor<EmbedDatabase>(tx);
      const updated = await sql<{ entity_id: string }>`
        update search_documents
        set embedded_seq = ${claim.embed_seq}, embed_generation = ${generation}, embed_lease_until = null, embed_attempts = 0
        where entity_id = ${claim.entity_id} and embed_seq = ${claim.embed_seq} and embed_lease_until = ${lease}
        returning entity_id`.execute(db);
      if (updated.rows.length === 0) {
        await sql`update search_documents set embed_lease_until = null
                  where entity_id = ${claim.entity_id} and embed_lease_until = ${lease}`.execute(db);
        return 'dropped';
      }
      await sql`delete from search_chunks where entity_id = ${claim.entity_id}`.execute(db);
      if (rows.length === 0) return 'stored';
      const owned = ownerOf(tx);
      const createdAt = clock.now();
      const values = rows.map(
        ({ chunk, hash, vector }) =>
          sql`(${owned}, ${claim.entity_id}, ${generation}, ${chunk.index}, ${chunk.headingPath}, ${chunk.text}, ${hash}, ${vector}::vector, ${createdAt})`,
      );
      await sql`insert into search_chunks (owner_id, entity_id, model_key, chunk_index, heading_path, text, input_hash, embedding, created_at)
                values ${sql.join(values)}`.execute(db);
      return 'stored';
    });
  }

  async function handle(owner: OwnerScope, claim: Claim, lease: Date, signal: AbortSignal): Promise<void> {
    const entityId = claim.entity_id;
    const modelKey = provider.modelKey;
    if (modelKey === null) {
      await release(owner, claim, lease, false);
      return;
    }
    const generation = embeddingGeneration(modelKey);

    const snap = await snapshot(owner, claim, generation);
    if (snap === null) {
      const outcome = await settleMissingSource(owner, claim, lease);
      logger.info({ entityId, chunks: 0, reused: 0, outcome }, 'search embedding');
      return;
    }

    let prepared: Prepared | null;
    try {
      prepared = await prepare(snap, generation, signal);
    } catch (err) {
      // Tokenizing and inference are the only work here that can throw; a database error above or below surfaces instead.
      await release(owner, claim, lease, true);
      logger.warn({ entityId, errorName: err instanceof Error ? err.name : 'unknown', outcome: 'failed' }, 'search embedding');
      return;
    }
    if (prepared === null) {
      await release(owner, claim, lease, false);
      logger.info({ entityId, outcome: 'aborted' }, 'search embedding');
      return;
    }
    const outcome = await store(owner, claim, lease, generation, prepared.rows);
    logger.info({ entityId, chunks: prepared.rows.length, reused: prepared.reused, outcome }, 'search embedding');
  }

  return {
    id: 'platform.searchEmbedding',
    intervalMs: EMBED_TASK_INTERVAL_MS,

    async run(owner, signal) {
      if (provider.status() !== 'ready') return;
      // An entity is handled once per round, so a retry waits for the next round instead of looping here.
      const handled: string[] = [];
      while (handled.length < EMBED_ROUND_SIZE && !signal.aborted && provider.status() === 'ready') {
        const lease = new Date(clock.now().getTime() + EMBED_LEASE_MS);
        const claim = await claimNext(owner, handled, lease);
        if (claim === null) return;
        handled.push(claim.entity_id);
        await handle(owner, claim, lease, signal);
      }
    },
  };
}

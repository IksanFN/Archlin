import { sqlFor } from '@archlin/db/scoped';
import { NotFoundError } from '@archlin/kernel';
import type { Clock, OwnerScope, OwnerUnitOfWork, ReadTx, WriteTx } from '@archlin/kernel';
import { sql } from 'kysely';
import { FAILURES_SHOWN, WORKER_STALE_MS } from '../../contracts';
import type { DeliveryRefInput, EmbeddingRefInput, EmbeddingStatus, FailureItem, SystemStatus } from '../../contracts';
import { embeddingGeneration } from '../search/chunker';
import type { EmbeddingProvider } from '../search/embedding';
import type { SearchIndexer } from '../search/indexer';

export interface SystemStatusService {
  read(scope: OwnerScope): Promise<SystemStatus>;
  retryDelivery(tx: WriteTx, input: DeliveryRefInput): Promise<void>;
  dismissDelivery(tx: WriteTx, input: DeliveryRefInput): Promise<void>;
  retryEmbedding(tx: WriteTx, input: EmbeddingRefInput): Promise<void>;
  retryAllFailures(tx: WriteTx): Promise<{ deliveries: number; embeddings: number }>;
  reindexAll(tx: WriteTx): Promise<{ documents: number }>;
}

const failureNotFound = () => new NotFoundError('failure_not_found', 'Kegagalan tidak ditemukan');

const matching = (ref: DeliveryRefInput) =>
  sql`status = 'blocked' and event_id = ${ref.eventId}::uuid and handler_id = ${ref.handlerId}`;

// A fresh attempt budget, or the sweeper would block the delivery again after its first lost job.
const dueDelivery = (now: Date) =>
  sql`status = 'ready', attempts = 0, next_attempt_at = ${now}, enqueued_at = null, last_error_code = null`;

const dueEmbedding = (now: Date) => sql`embed_error = null, embed_attempts = 0, embed_requested_at = ${now}`;

export function createSystemStatusService(deps: {
  uow: OwnerUnitOfWork;
  provider: EmbeddingProvider;
  indexer: SearchIndexer;
  clock: Clock;
}): SystemStatusService {
  const { uow, provider, indexer, clock } = deps;

  async function readWorker(tx: ReadTx, now: Date): Promise<SystemStatus['worker']> {
    const { rows } = await sql<{ started_at: Date; seen_at: Date; embedding_status: EmbeddingStatus }>`
      select started_at, seen_at, embedding_status from public.worker_status where id = 'worker'`.execute(sqlFor(tx));
    const row = rows[0];
    if (row === undefined) return { state: 'never_seen', seenAt: null, startedAt: null, embedding: null };
    const running = now.getTime() - row.seen_at.getTime() <= WORKER_STALE_MS;
    return {
      state: running ? 'running' : 'stale',
      seenAt: row.seen_at.toISOString(),
      startedAt: row.started_at.toISOString(),
      embedding: running ? row.embedding_status : 'unknown',
    };
  }

  async function readSearch(tx: ReadTx): Promise<SystemStatus['search']> {
    const modelKey = provider.modelKey;
    const generation = modelKey === null ? null : embeddingGeneration(modelKey);
    const { rows } = await sql<{ documents: number; embedded: number; pending: number; failed: number; truncated: number }>`
      select count(*)::int as documents,
        count(*) filter (where d.embedded_seq = d.embed_seq and d.embed_generation = ${generation})::int as embedded,
        count(*) filter (where d.embedded_seq < d.embed_seq and d.embed_error is null)::int as pending,
        count(*) filter (where d.embed_error is not null)::int as failed,
        count(*) filter (where d.body_truncated)::int as truncated
      from public.search_documents d
      inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
      where e.deleted_at is null`.execute(sqlFor(tx));
    const counts = rows[0] ?? { documents: 0, embedded: 0, pending: 0, failed: 0, truncated: 0 };
    const coverage = modelKey === null || counts.documents === 0 ? null : counts.embedded / counts.documents;
    return { webModel: provider.status(), modelKey, ...counts, coverage };
  }

  async function readOutbox(tx: ReadTx): Promise<SystemStatus['outbox']> {
    const { rows } = await sql<{ pending: number; oldest: Date | null; blocked: number }>`
      select count(*) filter (where status in ('ready', 'enqueued'))::int as pending,
        min(created_at) filter (where status in ('ready', 'enqueued')) as oldest,
        count(*) filter (where status = 'blocked')::int as blocked
      from public.outbox_deliveries`.execute(sqlFor(tx));
    const row = rows[0];
    return { pending: row?.pending ?? 0, oldestPendingAt: row?.oldest?.toISOString() ?? null, blocked: row?.blocked ?? 0 };
  }

  async function readFailures(tx: ReadTx): Promise<FailureItem[]> {
    const db = sqlFor(tx);
    const { rows: deliveries } = await sql<{
      event_id: string;
      handler_id: string;
      type: string;
      last_error_code: string;
      attempts: number;
      created_at: Date;
    }>`
      select d.event_id, d.handler_id, e.type, d.last_error_code, d.attempts, d.created_at
      from public.outbox_deliveries d
      inner join public.outbox_events e on e.owner_id = d.owner_id and e.event_id = d.event_id
      where d.status = 'blocked'
      order by d.created_at desc, d.event_id, d.handler_id
      limit ${FAILURES_SHOWN}`.execute(db);
    const { rows: embeddings } = await sql<{
      entity_id: string;
      title: string;
      embed_error: 'provider_failed';
      embed_attempts: number;
      embed_requested_at: Date;
    }>`
      select d.entity_id, e.title, d.embed_error, d.embed_attempts, d.embed_requested_at
      from public.search_documents d
      inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
      where d.embed_error is not null and e.deleted_at is null
      order by d.embed_requested_at desc, d.entity_id
      limit ${FAILURES_SHOWN}`.execute(db);

    const failures: { at: Date; item: FailureItem }[] = [
      ...deliveries.map((row) => ({
        at: row.created_at,
        item: {
          kind: 'delivery' as const,
          eventId: row.event_id,
          handlerId: row.handler_id,
          eventType: row.type,
          errorCode: row.last_error_code,
          attempts: row.attempts,
          createdAt: row.created_at.toISOString(),
        },
      })),
      ...embeddings.map((row) => ({
        at: row.embed_requested_at,
        item: {
          kind: 'embedding' as const,
          entityId: row.entity_id,
          title: row.title,
          errorCode: row.embed_error,
          attempts: row.embed_attempts,
          requestedAt: row.embed_requested_at.toISOString(),
        },
      })),
    ];
    return failures
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, FAILURES_SHOWN)
      .map((failure) => failure.item);
  }

  // pg returns bigint and numeric as strings.
  async function readStorage(tx: ReadTx): Promise<SystemStatus['storage']> {
    const { rows } = await sql<{ database_bytes: string; file_bytes: string; file_count: number }>`
      select pg_database_size(current_database()) as database_bytes,
        coalesce(sum(size), 0) as file_bytes,
        count(*)::int as file_count
      from public.blobs`.execute(sqlFor(tx));
    const row = rows[0];
    return {
      databaseBytes: Number(row?.database_bytes ?? 0),
      fileBytes: Number(row?.file_bytes ?? 0),
      fileCount: row?.file_count ?? 0,
    };
  }

  async function readBackup(tx: ReadTx): Promise<SystemStatus['backup']> {
    const { rows } = await sql<{ finished_at: Date; size_bytes: string }>`
      select finished_at, size_bytes from public.backup_runs order by finished_at desc limit 1`.execute(sqlFor(tx));
    const row = rows[0];
    return {
      lastFinishedAt: row?.finished_at.toISOString() ?? null,
      lastSizeBytes: row === undefined ? null : Number(row.size_bytes),
    };
  }

  return {
    read(scope) {
      return uow.read(scope, async (tx) => {
        const now = clock.now();
        return {
          checkedAt: now.toISOString(),
          worker: await readWorker(tx, now),
          search: await readSearch(tx),
          outbox: await readOutbox(tx),
          failures: await readFailures(tx),
          storage: await readStorage(tx),
          backup: await readBackup(tx),
        };
      });
    },

    async retryDelivery(tx, input) {
      const { rows } = await sql`
        update public.outbox_deliveries set ${dueDelivery(clock.now())}
        where ${matching(input)}
        returning event_id`.execute(sqlFor(tx));
      if (rows.length === 0) throw failureNotFound();
    },

    async dismissDelivery(tx, input) {
      const { rows } = await sql`
        update public.outbox_deliveries set status = 'dismissed'
        where ${matching(input)}
        returning event_id`.execute(sqlFor(tx));
      if (rows.length === 0) throw failureNotFound();
    },

    async retryEmbedding(tx, input) {
      const { rows } = await sql`
        update public.search_documents d set ${dueEmbedding(clock.now())}
        from public.entities e
        where e.owner_id = d.owner_id and e.id = d.entity_id and e.deleted_at is null
          and d.entity_id = ${input.entityId}::uuid and d.embed_error is not null
        returning d.entity_id`.execute(sqlFor(tx));
      if (rows.length === 0) throw failureNotFound();
    },

    async retryAllFailures(tx) {
      const db = sqlFor(tx);
      const now = clock.now();
      const { rows: deliveries } = await sql`
        update public.outbox_deliveries set ${dueDelivery(now)}
        where status = 'blocked'
        returning event_id`.execute(db);
      // A trashed entity is not listed and the embedding task skips it, so its failure waits for a restore.
      const { rows: embeddings } = await sql`
        update public.search_documents d set ${dueEmbedding(now)}
        from public.entities e
        where e.owner_id = d.owner_id and e.id = d.entity_id and e.deleted_at is null and d.embed_error is not null
        returning d.entity_id`.execute(db);
      return { deliveries: deliveries.length, embeddings: embeddings.length };
    },

    // Trashed documents are queued too so a restore comes back current, but the count matches the live total shown.
    async reindexAll(tx) {
      await indexer.requestReindexAll(tx);
      const { rows } = await sql<{ documents: number }>`
        select count(*)::int as documents from public.search_documents d
        join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
        where e.deleted_at is null`.execute(sqlFor(tx));
      return { documents: rows[0]?.documents ?? 0 };
    },
  };
}

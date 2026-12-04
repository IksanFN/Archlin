import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { EmbeddingStatus } from '../../contracts';

export const HEARTBEAT_INTERVAL_MS = 30_000;

export async function writeWorkerHeartbeat(
  db: Kysely<unknown>,
  input: { startedAt: Date; now: Date; embedding: EmbeddingStatus; modelKey: string | null },
): Promise<void> {
  await sql`
    insert into public.worker_status (id, started_at, seen_at, embedding_status, model_key)
    values ('worker', ${input.startedAt}, ${input.now}, ${input.embedding}, ${input.modelKey})
    on conflict (id) do update set
      started_at = excluded.started_at,
      seen_at = excluded.seen_at,
      embedding_status = excluded.embedding_status,
      model_key = excluded.model_key`.execute(db);
}

import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { DeliveryChannelId, EmbeddingStatus } from '../../contracts';

export const HEARTBEAT_INTERVAL_MS = 30_000;

export async function writeWorkerHeartbeat(
  db: Kysely<unknown>,
  input: {
    startedAt: Date;
    now: Date;
    embedding: EmbeddingStatus;
    modelKey: string | null;
    notifyChannels: readonly DeliveryChannelId[];
  },
): Promise<void> {
  await sql`
    insert into public.worker_status (id, started_at, seen_at, embedding_status, model_key, notify_channels)
    values ('worker', ${input.startedAt}, ${input.now}, ${input.embedding}, ${input.modelKey},
            ${[...input.notifyChannels]}::text[])
    on conflict (id) do update set
      started_at = excluded.started_at,
      seen_at = excluded.seen_at,
      embedding_status = excluded.embedding_status,
      model_key = excluded.model_key,
      notify_channels = excluded.notify_channels`.execute(db);
}

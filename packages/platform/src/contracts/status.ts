import { z } from 'zod';
import type { EmbeddingStatus } from './embedding';

export const WORKER_STALE_MS = 90_000;
export const FAILURES_SHOWN = 50;
// `<module id>.<handler name>`, shared by the job pointer and by the actions on a failed delivery.
export const HANDLER_ID_PATTERN = /^[a-z][a-z0-9]{1,15}\.[a-z][a-zA-Z0-9]{0,47}$/;

export type WorkerState = 'running' | 'stale' | 'never_seen';

export type FailureItem =
  | { kind: 'delivery'; eventId: string; handlerId: string; eventType: string; errorCode: string; attempts: number; createdAt: string }
  | { kind: 'embedding'; entityId: string; title: string; errorCode: 'provider_failed'; attempts: number; requestedAt: string };

// A stale heartbeat reports `unknown`: the worker's last model status may no longer hold.
export type WorkerEmbeddingStatus = EmbeddingStatus | 'unknown';

export interface SystemStatus {
  checkedAt: string;
  worker: { state: WorkerState; seenAt: string | null; startedAt: string | null; embedding: WorkerEmbeddingStatus | null };
  search: {
    webModel: EmbeddingStatus;
    modelKey: string | null;
    documents: number;
    embedded: number;
    pending: number;
    failed: number;
    truncated: number;
    coverage: number | null;
  };
  outbox: { pending: number; oldestPendingAt: string | null; blocked: number };
  failures: FailureItem[];
  storage: { databaseBytes: number; fileBytes: number; fileCount: number };
  backup: { lastFinishedAt: string | null; lastSizeBytes: number | null };
}

export const deliveryRefInputSchema = z.strictObject({
  eventId: z.uuid(),
  handlerId: z.string().regex(HANDLER_ID_PATTERN),
});
export type DeliveryRefInput = z.infer<typeof deliveryRefInputSchema>;

export const embeddingRefInputSchema = z.strictObject({ entityId: z.uuid() });
export type EmbeddingRefInput = z.infer<typeof embeddingRefInputSchema>;

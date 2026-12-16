import { readSchemaStatus } from '@archlin/db/migrations';
import type { Clock, Logger, ModuleRegistry, OwnerUnitOfWork } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import type { DeliveryChannelId, EmbeddingStatus } from '@archlin/platform/contracts';
import {
  BLOB_GC_GRACE_MS,
  createDeliveryConsumer,
  createOutboxRelay,
  HEARTBEAT_INTERVAL_MS,
  writeWorkerHeartbeat,
} from '@archlin/platform/server';
import type { FileStorage, PeriodicTask, TreeService } from '@archlin/platform/server';
import type { Kysely } from 'kysely';
import type { WorkerQueue } from './pg-boss-queue';

export interface WorkerRuntimeDeps {
  db: Kysely<unknown>;
  uow: OwnerUnitOfWork;
  registry: ModuleRegistry;
  queue: WorkerQueue;
  clock: Clock;
  logger: Logger;
  expectedMigrations: readonly string[];
  tree: TreeService;
  files: FileStorage;
  listOwnerIds: () => Promise<string[]>;
  tasks: readonly PeriodicTask[];
  heartbeat?: () => { embedding: EmbeddingStatus; modelKey: string | null; notifyChannels: readonly DeliveryChannelId[] };
  heartbeatIntervalMs?: number;
  pollIntervalMs?: number;
  sweepIntervalMs?: number;
  schemaPollMs?: number;
  trashPurgeIntervalMs?: number;
  stagingSweepIntervalMs?: number;
}

export interface WorkerRuntime {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export class SchemaMismatchError extends Error {
  override readonly name = 'SchemaMismatchError';
}

export function createWorkerRuntime(deps: WorkerRuntimeDeps): WorkerRuntime {
  const { db, uow, registry, queue, clock, logger, expectedMigrations, tree, files, listOwnerIds, tasks, heartbeat } = deps;
  const pollIntervalMs = deps.pollIntervalMs ?? 1000;
  const sweepIntervalMs = deps.sweepIntervalMs ?? 30_000;
  const schemaPollMs = deps.schemaPollMs ?? 5000;
  const trashPurgeIntervalMs = deps.trashPurgeIntervalMs ?? 3_600_000;
  const stagingSweepIntervalMs = deps.stagingSweepIntervalMs ?? 21_600_000;
  const heartbeatIntervalMs = deps.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;

  const relay = createOutboxRelay({ db, uow, queue, clock, logger });
  const consumer = createDeliveryConsumer({ uow, registry, clock, logger });

  const stopping = new AbortController();
  const loops: Promise<void>[] = [];

  // Resolves early when the runtime stops, so a long interval never delays shutdown.
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (stopping.signal.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(done, ms);
      function done(): void {
        clearTimeout(timer);
        stopping.signal.removeEventListener('abort', done);
        resolve();
      }
      stopping.signal.addEventListener('abort', done, { once: true });
    });

  async function attempt(name: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (err) {
      logger.error({ err, loop: name }, 'worker loop iteration failed');
    }
  }

  // A loop awaits its own work before sleeping, so a slow tick can never overlap the next one.
  async function loop(name: string, intervalMs: number, work: () => Promise<unknown>): Promise<void> {
    while (!stopping.signal.aborted) {
      await attempt(name, work);
      await sleep(intervalMs);
    }
  }

  // The first beat is awaited, so a started worker is visible before any other loop gets going.
  async function startHeartbeat(read: NonNullable<WorkerRuntimeDeps['heartbeat']>): Promise<void> {
    const startedAt = clock.now();
    const beat = async () => writeWorkerHeartbeat(db, { ...read(), startedAt, now: clock.now() });
    await attempt('heartbeat', beat);
    loops.push(sleep(heartbeatIntervalMs).then(() => loop('heartbeat', heartbeatIntervalMs, beat)));
  }

  // Never process events against a schema this build does not match: wait while migrations are pending, stop when the
  // database is newer than the code.
  async function waitForSchema(): Promise<void> {
    for (;;) {
      const status = await readSchemaStatus(db, expectedMigrations);
      if (status.status === 'ok') return;
      if (status.status === 'unknown_migrations') {
        throw new SchemaMismatchError(`Database has unknown migrations (${status.unknown.length}); this worker build is older than the schema`);
      }
      if (stopping.signal.aborted) return;
      logger.warn({ pending: status.missing.length }, 'waiting for pending migrations');
      await sleep(schemaPollMs);
    }
  }

  async function purgeExpiredTrash(): Promise<void> {
    let roots = 0;
    let count = 0;
    for (const ownerId of await listOwnerIds()) {
      const purged = await uow.write(issueOwnerScope(ownerId), (tx) => tree.purgeExpired(tx));
      roots += purged.roots;
      count += purged.count;
    }
    if (roots + count > 0) logger.info({ roots, count });
  }

  // Staging holds no owner data, so one sweep covers everyone. A day matches the blob grace period: no upload takes longer.
  async function sweepStaging(): Promise<void> {
    const removed = await files.sweepStaging(new Date(clock.now().getTime() - BLOB_GC_GRACE_MS));
    if (removed > 0) logger.info({ removed }, 'staging files swept');
  }

  // One failing owner is logged and skipped so the remaining owners still get their turn.
  async function runForEveryOwner(task: PeriodicTask): Promise<void> {
    for (const ownerId of await listOwnerIds()) {
      if (stopping.signal.aborted) return;
      try {
        await task.run(issueOwnerScope(ownerId), stopping.signal);
      } catch (err) {
        logger.error({ err, task: task.id }, 'periodic task failed');
      }
    }
  }

  return {
    async start() {
      await waitForSchema();
      if (stopping.signal.aborted) return;
      await queue.work((data) => consumer.handle(data));
      if (heartbeat) await startHeartbeat(heartbeat);
      loops.push(
        loop('relay', pollIntervalMs, () => relay.tick()),
        loop('sweep', sweepIntervalMs, () => relay.sweep()),
        loop('trash-purge', trashPurgeIntervalMs, purgeExpiredTrash),
        loop('staging-sweep', stagingSweepIntervalMs, sweepStaging),
        ...tasks.map((task) => loop(task.id, task.intervalMs, () => runForEveryOwner(task))),
      );
      logger.info({}, 'worker started');
    },

    async stop() {
      stopping.abort();
      await Promise.all(loops);
      await queue.stop();
      logger.info({}, 'worker stopped');
    },
  };
}

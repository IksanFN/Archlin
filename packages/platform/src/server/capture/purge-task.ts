import { sqlFor } from '@archlin/db/scoped';
import type { Clock, Logger, OwnerUnitOfWork, WriteTx } from '@archlin/kernel';
import { DISCARD_RETENTION_DAYS } from '../../contracts';
import type { PeriodicTask } from '../tasks/periodic-task';
import type { CaptureDatabase } from './schema';

// Hourly rather than daily, so a worker restart cannot push a purge back by a whole day.
export const INBOX_PURGE_INTERVAL_MS = 3_600_000;

const RETENTION_MS = DISCARD_RETENTION_DAYS * 86_400_000;

// The item's file rows cascade, which is what releases their blobs to the ordinary collection.
export async function purgeDiscardedItems(tx: WriteTx, now: Date): Promise<number> {
  const purged = await sqlFor<CaptureDatabase>(tx)
    .deleteFrom('inbox_items')
    .where('status', '=', 'discarded')
    .where('discarded_at', '<', new Date(now.getTime() - RETENTION_MS))
    .returning('id')
    .execute();
  return purged.length;
}

export function createInboxPurgeTask(deps: { uow: OwnerUnitOfWork; clock: Clock; logger: Logger }): PeriodicTask {
  const { uow, clock, logger } = deps;
  return {
    id: 'platform.inboxPurge',
    intervalMs: INBOX_PURGE_INTERVAL_MS,
    async run(owner) {
      const purged = await uow.write(owner, (tx) => purgeDiscardedItems(tx, clock.now()));
      if (purged > 0) logger.info({ purged }, 'inbox purge');
    },
  };
}

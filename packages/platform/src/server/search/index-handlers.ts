import { defineHandler } from '@archlin/kernel';
import type { Clock, PlatformHandlerFactory } from '@archlin/kernel';
import { entityCreated, entityUpdated } from '../entities';
import { createSearchIndexer } from './indexer';

// Sync, so the keyword document commits or rolls back together with the change that caused it.
export function platformHandlers(deps: { clock: Clock }): PlatformHandlerFactory {
  return (kinds) => {
    const indexer = createSearchIndexer({ registry: kinds, clock: deps.clock });
    return [
      defineHandler({
        id: 'indexOnCreate',
        event: entityCreated,
        mode: 'sync',
        handle: async (event, tx) => {
          await indexer.index(tx, event.aggregateId);
        },
      }),
      defineHandler({
        id: 'indexOnUpdate',
        event: entityUpdated,
        mode: 'sync',
        handle: async (event, tx) => {
          await indexer.index(tx, event.aggregateId);
        },
      }),
    ];
  };
}

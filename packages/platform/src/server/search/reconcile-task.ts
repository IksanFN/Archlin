import { sqlFor } from '@archlin/db/scoped';
import type { Clock, KindLookup, Logger, OwnerUnitOfWork } from '@archlin/kernel';
import { sql } from 'kysely';
import type { EntitiesDatabase } from '../entities';
import type { PeriodicTask } from '../tasks';
import { embeddingGeneration } from './chunker';
import type { EmbeddingProvider } from './embedding';
import type { SearchIndexer } from './indexer';
import type { SearchDatabase } from './schema';

export const RECONCILE_INTERVAL_MS = 60_000;
export const RECONCILE_BATCH = 100;

type ReconcileDatabase = EntitiesDatabase & SearchDatabase;

// Safety net behind the sync indexing handlers: it repairs what a handler could not know about, such as
// documents lost to a restore, text rules that changed, or a model that was replaced.
export function createSearchReconcileTask(deps: {
  uow: OwnerUnitOfWork;
  registry: KindLookup;
  indexer: SearchIndexer;
  provider: EmbeddingProvider;
  clock: Clock;
  logger: Logger;
}): PeriodicTask {
  const { uow, registry, indexer, provider, clock, logger } = deps;
  // The missing scan resumes after the last id it saw, so entities the provider cannot map never starve the ones after them.
  const missingCursor = new Map<string, string>();

  return {
    id: 'platform.searchReconcile',
    intervalMs: RECONCILE_INTERVAL_MS,

    async run(owner) {
      const kinds = [...registry.searchableKinds];

      const after = missingCursor.get(owner.ownerId);
      const scan = await uow.write(owner, async (tx) => {
        const { rows } = await sql<{ id: string }>`
          select e.id from entities e
          where e.kind = any(${kinds}::text[]) and e.deleted_at is null
            and ${after === undefined ? sql`true` : sql`e.id > ${after}::uuid`}
            and not exists (select 1 from search_documents d where d.owner_id = e.owner_id and d.entity_id = e.id)
          order by e.id
          limit ${RECONCILE_BATCH}`.execute(sqlFor<ReconcileDatabase>(tx));
        let indexed = 0;
        for (const row of rows) {
          if ((await indexer.index(tx, row.id)) === 'indexed') indexed += 1;
        }
        return { indexed, unmapped: rows.length - indexed, last: rows.at(-1)?.id, full: rows.length === RECONCILE_BATCH };
      });
      if (scan.full && scan.last !== undefined) missingCursor.set(owner.ownerId, scan.last);
      else missingCursor.delete(owner.ownerId);
      const { indexed: missing, unmapped } = scan;

      const stale = await uow.write(owner, async (tx) => {
        const { rows } = await sql<{ entity_id: string }>`
          select entity_id from search_documents
          where keyword_stale and kind = any(${kinds}::text[])
          order by entity_id
          limit ${RECONCILE_BATCH}`.execute(sqlFor<ReconcileDatabase>(tx));
        let rebuilt = 0;
        for (const row of rows) {
          if ((await indexer.index(tx, row.entity_id)) === 'indexed') rebuilt += 1;
        }
        return rebuilt;
      });

      let requeued = 0;
      if (provider.modelKey !== null) {
        const generation = embeddingGeneration(provider.modelKey);
        requeued = await uow.write(owner, async (tx) => {
          const result = await sql`
            update search_documents
            set embed_seq = embed_seq + 1, embed_requested_at = ${clock.now()}
            where entity_id in (
              select entity_id from search_documents
              where embedded_seq = embed_seq and embed_generation is distinct from ${generation}
              order by entity_id
              limit ${RECONCILE_BATCH}
            )`.execute(sqlFor<ReconcileDatabase>(tx));
          return Number(result.numAffectedRows ?? 0);
        });
      }

      if (missing > 0 || stale > 0 || requeued > 0) {
        logger.info({ missing, stale, requeued }, 'search reconcile');
      }
      // A live entity of a searchable kind that its provider cannot describe is a broken module row, not routine work.
      if (unmapped > 0) logger.warn({ unmapped }, 'search reconcile');
    },
  };
}

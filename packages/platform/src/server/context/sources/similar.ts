import { sqlFor } from '@archlin/db/scoped';
import { defineContextSource } from '@archlin/kernel';
import type { ContextSource, KindLookup } from '@archlin/kernel';
import { sql } from 'kysely';
import type { RawBuilder } from 'kysely';
import { SIMILAR_LIMIT } from '../../../contracts';
import { SIMILAR_REASON } from '../../resurfacing/copy';
import { embeddingGeneration } from '../../search/chunker';
import type { EmbeddingProvider } from '../../search/embedding';
import { applySemanticSession } from '../../search/strategies';
import type { ContextSettings } from '../settings';

export const SIMILAR_CHUNK_CANDIDATES = 50;

// Exported for the planner test and the threshold report. Run it after applySemanticSession.
export function similarSql(input: {
  entityId: string;
  generation: string;
  kinds: readonly string[];
  threshold: number;
  limit: number;
}): RawBuilder<{ entity_id: string; score: number }> {
  const { entityId, generation, kinds, threshold, limit } = input;
  // The mean is read through a scalar subquery so the HNSW index can order by it; without chunks it is null and
  // no score passes. Exclusions sit inside the nearest scan, so excluded pages do not use up the candidates.
  return sql<{ entity_id: string; score: number }>`
    with subject as materialized (
      select avg(embedding) as mean from public.search_chunks
      where entity_id = ${entityId} and model_key = ${generation}
    ),
    nearest as (
      select c.entity_id, (1 - (c.embedding <=> (select mean from subject)))::double precision as score
      from public.search_chunks c
      inner join public.entities e on e.owner_id = c.owner_id and e.id = c.entity_id
      inner join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
      where c.model_key = ${generation}
        and c.entity_id <> ${entityId}
        and e.deleted_at is null
        and e.kind = any(${[...kinds]}::text[])
        and s.archived_at is null
        and not exists (select 1 from public.links l
                        where l.owner_id = c.owner_id and l.source_id = ${entityId} and l.target_id = c.entity_id)
        and not exists (select 1 from public.links l
                        where l.owner_id = c.owner_id and l.source_id = c.entity_id and l.target_id = ${entityId})
      order by c.embedding <=> (select mean from subject)
      limit ${SIMILAR_CHUNK_CANDIDATES}
    )
    select entity_id, max(score) as score
    from nearest
    group by entity_id
    having max(score) >= ${threshold}
    order by score desc, entity_id
    limit ${limit}`;
}

// Compares stored vectors only, so opening a page never runs the model.
export function createSimilarSource(deps: {
  provider: Pick<EmbeddingProvider, 'modelKey'>;
  settings: ContextSettings;
  // Only pages are listed: attachments are embedded too, and a page's own files would otherwise top its list.
  kinds: Pick<KindLookup, 'treeableKinds'>;
}): ContextSource {
  const { provider, settings, kinds } = deps;
  return defineContextSource({
    id: 'platform.similar',

    async related(subject, tx) {
      const modelKey = provider.modelKey;
      if (subject.entity === null || modelKey === null) return [];
      const db = sqlFor(tx);
      await applySemanticSession(db);
      const { rows } = await similarSql({
        entityId: subject.entity.id,
        generation: embeddingGeneration(modelKey),
        kinds: kinds.treeableKinds,
        threshold: settings.similarThreshold,
        limit: SIMILAR_LIMIT,
      }).execute(db);
      return rows.map((row) => ({
        entityId: row.entity_id,
        reason: SIMILAR_REASON,
        score: row.score,
        severity: 'info' as const,
      }));
    },
  });
}

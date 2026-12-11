import { sqlFor } from '@archlin/db/scoped';
import type {
  ContextSource,
  ContextSubject,
  Logger,
  ModuleRegistry,
  OwnerScope,
  OwnerUnitOfWork,
  ReadTx,
  RelatedItem,
} from '@archlin/kernel';
import { sql } from 'kysely';
import { CONTEXT_PANEL_LIMIT, CONTEXT_SOURCE_TIMEOUT_MS, CONTEXT_WARNINGS_LIMIT } from '../../contracts';
import type { BriefingEntityView, ContextEntry, ContextPanel } from '../../contracts';
import { hydrateEntityViews } from '../resurfacing/entity-views';
import { failureCode, withDeadline } from '../search/deadline';
import type { EmbeddingProvider } from '../search/embedding';
import type { ContextSettings } from './settings';
import { createBacklinkSource } from './sources/backlink';
import { createExplicitTriggerSource } from './sources/explicit-trigger';
import { createSimilarSource } from './sources/similar';

export interface ContextPanelServiceDeps {
  uow: OwnerUnitOfWork;
  registry: ModuleRegistry;
  provider: Pick<EmbeddingProvider, 'modelKey'>;
  settings: ContextSettings;
  logger: Logger;
  timeoutMs?: number;
}

export interface ContextPanelService {
  forEntity(scope: OwnerScope, entityId: string): Promise<ContextPanel>;
  // For captured text, which is not a page yet.
  forText(scope: OwnerScope, text: string): Promise<ContextPanel>;
}

async function loadSubject(tx: ReadTx, entityId: string): Promise<ContextSubject | null> {
  const { rows } = await sql<{
    id: string;
    kind: string;
    space_id: string;
    title: string;
    body: string;
    tag_ids: string[];
  }>`
    select e.id, e.kind, e.space_id, coalesce(d.title, e.title) as title, coalesce(d.body_text, '') as body,
           array(select t.tag_id::text from public.entity_tags t
                 where t.owner_id = e.owner_id and t.entity_id = e.id) as tag_ids
    from public.entities e
    left join public.search_documents d on d.owner_id = e.owner_id and d.entity_id = e.id
    where e.id = ${entityId} and e.deleted_at is null`.execute(sqlFor(tx));
  const row = rows[0];
  if (!row) return null;
  return {
    entity: { id: row.id, kind: row.kind },
    title: row.title,
    text: row.body,
    tagIds: row.tag_ids,
    spaceId: row.space_id,
  };
}

// One entry per page. A warning shows only a warning's message: an info note must not read as the thing to heed.
function toEntry(entity: BriefingEntityView, items: readonly RelatedItem[]): ContextEntry {
  const warnings = items.filter((item) => item.severity === 'warning');
  return {
    entity,
    reasons: [...new Set(items.map((item) => item.reason))],
    score: Math.max(...items.map((item) => item.score)),
    severity: warnings.length > 0 ? 'warning' : 'info',
    message: (warnings.length > 0 ? warnings : items).find((item) => item.message !== undefined)?.message ?? null,
  };
}

const byScoreThenTitle = (a: ContextEntry, b: ContextEntry): number =>
  b.score - a.score || a.entity.title.localeCompare(b.entity.title, 'id-ID') || (a.entity.id < b.entity.id ? -1 : 1);

export function createContextPanelService(deps: ContextPanelServiceDeps): ContextPanelService {
  const { uow, registry, provider, settings, logger } = deps;
  const timeoutMs = deps.timeoutMs ?? CONTEXT_SOURCE_TIMEOUT_MS;
  const sources: readonly ContextSource[] = [
    createExplicitTriggerSource(),
    createBacklinkSource(),
    createSimilarSource({ provider, settings, kinds: registry }),
    ...registry.contextSources,
  ];

  // Each source reads in its own transaction under a deadline, so one that is slow or broken costs only itself.
  async function ask(
    scope: OwnerScope,
    subject: ContextSubject,
    source: ContextSource,
  ): Promise<RelatedItem[] | null> {
    try {
      return await withDeadline(
        uow.read(scope, async (tx) => {
          await sql`select set_config('statement_timeout', ${`${timeoutMs}ms`}, true)`.execute(sqlFor(tx));
          return source.related(subject, tx);
        }),
        timeoutMs,
      );
    } catch (err) {
      logger.warn({ sourceId: source.id, errorCode: failureCode(err) }, 'context source failed');
      return null;
    }
  }

  async function panelFor(scope: OwnerScope, subject: ContextSubject): Promise<ContextPanel> {
    const results = await Promise.all(sources.map((source) => ask(scope, subject, source)));
    const byEntity = new Map<string, RelatedItem[]>();
    // Results are in source order, which is the order the reasons of a page are read in.
    for (const item of results.flatMap((result) => result ?? [])) {
      if (item.entityId === subject.entity?.id) continue;
      const items = byEntity.get(item.entityId);
      if (items) items.push(item);
      else byEntity.set(item.entityId, [item]);
    }
    const views = await uow.read(scope, (tx) => hydrateEntityViews(tx, [...byEntity.keys()]));
    const entries = [...byEntity]
      .flatMap(([entityId, items]) => {
        const entity = views.get(entityId);
        return entity ? [toEntry(entity, items)] : [];
      })
      .sort(byScoreThenTitle);
    return {
      warnings: entries.filter((entry) => entry.severity === 'warning').slice(0, CONTEXT_WARNINGS_LIMIT),
      related: entries.filter((entry) => entry.severity === 'info').slice(0, CONTEXT_PANEL_LIMIT),
      degraded: sources.filter((_, index) => results[index] === null).map((source) => source.id),
    };
  }

  return {
    async forEntity(scope, entityId) {
      const subject = await uow.read(scope, (tx) => loadSubject(tx, entityId));
      return subject ? panelFor(scope, subject) : { warnings: [], related: [], degraded: [] };
    },

    forText: (scope, text) => panelFor(scope, { entity: null, title: '', text, tagIds: [], spaceId: null }),
  };
}

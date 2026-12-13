import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { NotFoundError, ValidationError } from '@archlin/kernel';
import type {
  BriefingSectionDefinition,
  Clock,
  Ids,
  KindLookup,
  Logger,
  ModuleRegistry,
  OwnerScope,
  OwnerUnitOfWork,
  ReadTx,
  ResurfaceContext,
  ResurfacingStrategy,
  SurfaceItem,
  SurfaceNotify,
} from '@archlin/kernel';
import { sql } from 'kysely';
import { BRIEFING_STRATEGY_TIMEOUT_MS, normalizeTime } from '../../contracts';
import type {
  Briefing,
  BriefingActInput,
  BriefingActResult,
  BriefingBadge,
  BriefingEntry,
  BriefingSectionView,
  DigestCounts,
  RecentEntity,
} from '../../contracts';
import { failureCode, withDeadline } from '../search/deadline';
import { hydrateEntityViews } from './entity-views';
import { ownerContext } from './owner-context';
import { PLATFORM_SECTION_IDS, PLATFORM_SECTIONS } from './sections';
import { createDailyPinStrategy } from './strategies/daily-pin';
import { createInboxAgingStrategy } from './strategies/inbox-aging';
import { createOnceReminderStrategy } from './strategies/once-reminder';
import { createRediscoverStrategy, REDISCOVER_STRATEGY_ID } from './strategies/rediscover';
import { createSpacedReviewStrategy } from './strategies/spaced-review';

const RECENT_PAGES = 3;
const STRATEGY_FAILED = 'briefing strategy failed';

export function platformStrategies(deps: {
  kinds: Pick<KindLookup, 'treeableKinds'>;
  ids: Ids;
}): ResurfacingStrategy[] {
  return [
    createOnceReminderStrategy(),
    createDailyPinStrategy(),
    createSpacedReviewStrategy(),
    createInboxAgingStrategy(),
    createRediscoverStrategy(deps),
  ];
}

export interface BriefingServiceDeps {
  uow: OwnerUnitOfWork;
  registry: ModuleRegistry;
  clock: Clock;
  ids: Ids;
  logger: Logger;
  timeoutMs?: number;
}

export interface BriefingService {
  get(scope: OwnerScope): Promise<Briefing>;
  // Entries left to handle; rediscovery is an offer, not a chore, and the Inbox has its own badge.
  badge(scope: OwnerScope): Promise<BriefingBadge>;
  act(scope: OwnerScope, input: BriefingActInput): Promise<BriefingActResult>;
  digestCounts(scope: OwnerScope): Promise<DigestCounts>;
}

interface Composed {
  entry: BriefingEntry;
  notify: SurfaceNotify;
}

export function createBriefingService(deps: BriefingServiceDeps): BriefingService {
  const { uow, registry, clock, logger } = deps;
  const timeoutMs = deps.timeoutMs ?? BRIEFING_STRATEGY_TIMEOUT_MS;
  const strategies = [...platformStrategies({ kinds: registry, ids: deps.ids }), ...registry.resurfacingStrategies];
  const definitions: BriefingSectionDefinition[] = [...PLATFORM_SECTIONS, ...registry.briefingSections].sort(
    (a, b) => a.order - b.order,
  );
  const sections = new Map(definitions.map((definition) => [definition.id, definition]));
  const orderOf = (section: string): number => sections.get(section)?.order ?? 0;
  const labelOf = (section: BriefingSectionDefinition): string =>
    section.digestLabel ?? section.label.toLocaleLowerCase('id-ID');

  // A module strategy may only fill sections it declared, whatever its items claim.
  function declared(strategy: ResurfacingStrategy, item: SurfaceItem): boolean {
    return strategy.sections.includes(item.section) && sections.has(item.section);
  }

  // Each strategy reads in its own transaction under a deadline, so one that is slow or broken costs only itself.
  async function collect(
    scope: OwnerScope,
    ctx: ResurfaceContext,
    strategy: ResurfacingStrategy,
  ): Promise<SurfaceItem[] | null> {
    try {
      const items = await withDeadline(
        uow.read(scope, async (tx) => {
          await sql`select set_config('statement_timeout', ${`${timeoutMs}ms`}, true)`.execute(sqlFor(tx));
          return strategy.collect(ctx, tx);
        }),
        timeoutMs,
      );
      const kept = items.filter((item) => declared(strategy, item));
      if (kept.length < items.length) {
        logger.warn({ strategyId: strategy.id, errorCode: 'invalid_section' }, STRATEGY_FAILED);
      }
      return kept.map((item) => ({ ...item, strategyId: strategy.id }));
    } catch (err) {
      // The error itself stays out: a driver or module message can quote note content.
      logger.warn({ strategyId: strategy.id, errorCode: failureCode(err) }, STRATEGY_FAILED);
      return null;
    }
  }

  const compareItems = (a: SurfaceItem, b: SurfaceItem): number =>
    orderOf(a.section) - orderOf(b.section) || b.priority - a.priority || (a.key < b.key ? -1 : 1);

  // One entry per page, led by its most pressing item; the others come back on their own once it is handled.
  function merge(
    items: readonly SurfaceItem[],
  ): { item: SurfaceItem; notify: SurfaceNotify; alsoReasons: string[] }[] {
    const groups = new Map<string, SurfaceItem[]>();
    for (const item of items) {
      const group = item.entity ? item.entity.id : item.key;
      const members = groups.get(group);
      if (members) members.push(item);
      else groups.set(group, [item]);
    }
    return [...groups.values()].flatMap((members) => {
      // Spec 9.2: a page shown in another section is not also offered as forgotten.
      const pressing = members.filter((item) => item.section !== PLATFORM_SECTION_IDS.rediscover);
      const [primary, ...rest] = (pressing.length > 0 ? pressing : members).sort(compareItems);
      if (!primary) return [];
      // The digest must still mention the page when a leading item stays out of it, as a timed reminder does.
      const notify = [primary, ...rest].some((item) => item.notify === 'digest') ? 'digest' : primary.notify;
      return [{ item: primary, notify, alsoReasons: rest.map((item) => item.reason) }];
    });
  }

  async function compose(
    scope: OwnerScope,
    options: { rediscover: boolean },
  ): Promise<{ ctx: ResurfaceContext; composed: Composed[]; failed: Set<string> }> {
    const ctx = await uow.read(scope, (tx) => ownerContext(tx, clock));
    const wanted = options.rediscover
      ? strategies
      : strategies.filter((strategy) => !strategy.sections.includes(PLATFORM_SECTION_IDS.rediscover));
    const results = await Promise.all(wanted.map((strategy) => collect(scope, ctx, strategy)));
    const failed = new Set<string>();
    results.forEach((result, index) => {
      if (result === null) for (const section of wanted[index]?.sections ?? []) failed.add(section);
    });

    const items = results.flatMap((result) => result ?? []);
    const entityIds = [...new Set(items.flatMap((item) => (item.entity ? [item.entity.id] : [])))];
    const views = await uow.read(scope, (tx) => hydrateEntityViews(tx, entityIds));
    const alive = items.filter((item) => !item.entity || views.has(item.entity.id));

    const composed = merge(alive).map(({ item, notify, alsoReasons }) => ({
      notify,
      entry: {
        key: item.key,
        strategyId: item.strategyId,
        section: item.section,
        reason: item.reason,
        alsoReasons,
        priority: item.priority,
        actions: [...item.actions],
        count: item.count ?? 1,
        entity: item.entity ? (views.get(item.entity.id) ?? null) : null,
      },
    }));
    composed.sort(
      ({ entry: a }, { entry: b }) =>
        orderOf(a.section) - orderOf(b.section) ||
        b.priority - a.priority ||
        (a.entity?.title ?? '').localeCompare(b.entity?.title ?? '', 'id-ID') ||
        (a.key < b.key ? -1 : 1),
    );
    return { ctx, composed, failed };
  }

  const countIn = (entries: readonly BriefingEntry[], section: string): number =>
    entries.reduce((sum, entry) => (entry.section === section ? sum + entry.count : sum), 0);

  async function recentlyViewed(tx: ReadTx): Promise<RecentEntity[]> {
    const { rows } = await sql<{
      id: string;
      kind: string;
      title: string;
      icon: string | null;
      space_id: string;
      space_slug: string;
      updated_at: Date;
    }>`
      select e.id, e.kind, e.title, e.icon, e.space_id, s.slug as space_slug, e.updated_at
      from public.entities e
      join public.spaces s on s.owner_id = e.owner_id and s.id = e.space_id
      where e.deleted_at is null and e.last_viewed_at is not null and e.kind = any(${registry.treeableKinds}::text[])
      order by e.last_viewed_at desc, e.id desc
      limit ${RECENT_PAGES}`.execute(sqlFor(tx));
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      icon: row.icon,
      spaceId: row.space_id,
      spaceSlug: row.space_slug,
      updatedAt: row.updated_at.toISOString(),
    }));
  }

  async function recordedToday(tx: ReadTx, ctx: ResurfaceContext, itemKey: string): Promise<boolean> {
    const { rows } = await sql`
      select 1 from public.briefing_actions where day = ${ctx.today} and item_key = ${itemKey}`.execute(sqlFor(tx));
    return rows.length > 0;
  }

  return {
    async get(scope) {
      const { ctx, composed, failed } = await compose(scope, { rediscover: true });
      const entries = composed.map(({ entry }) => entry);
      const sectionViews: BriefingSectionView[] = definitions.map((section) => ({
        id: section.id,
        label: section.label,
        summaryLabel: labelOf(section),
        icon: section.icon,
        order: section.order,
        failed: failed.has(section.id),
        count: countIn(entries, section.id),
      }));
      const idle = entries.every((entry) => entry.section === PLATFORM_SECTION_IDS.rediscover);
      return uow.read(scope, async (tx) => {
        const { rows } = await sql<{
          digest_time: string;
          skip_weekends: boolean;
          done: number;
          next_due_on: string | null;
        }>`
          select s.digest_time::text as digest_time, s.skip_weekends,
                 -- A dismissed suggestion is not work done, matching the badge.
                 (select count(*)::int from public.briefing_actions a
                   where a.day = ${ctx.today} and a.strategy_id <> ${REDISCOVER_STRATEGY_ID}) as done,
                 (select min(r.due_on)::text
                    from public.review_schedules r
                    join public.entities e
                      on e.owner_id = r.owner_id and e.id = r.entity_id and e.deleted_at is null
                   where r.status = 'active' and r.due_on > ${ctx.today}) as next_due_on
          from public.user_settings s
          where s.owner_id = ${ownerOf(tx)}::uuid`.execute(sqlFor(tx));
        const settings = rows[0];
        if (!settings) throw new Error('The owner has no settings row');
        return {
          today: ctx.today,
          timezone: ctx.timezone,
          entries,
          sections: sectionViews,
          doneToday: settings.done,
          recent: idle ? await recentlyViewed(tx) : [],
          digestTime: normalizeTime(settings.digest_time),
          skipWeekends: settings.skip_weekends,
          nextDueOn: settings.next_due_on,
        };
      });
    },

    async badge(scope) {
      const { composed } = await compose(scope, { rediscover: false });
      return { remaining: composed.filter(({ entry }) => entry.section !== PLATFORM_SECTION_IDS.inbox).length };
    },

    async act(scope, input) {
      const strategy = strategies.find((candidate) => candidate.id === input.strategyId);
      if (!strategy) throw new NotFoundError('briefing_strategy_not_found', 'Bagian briefing tidak dikenali');
      return uow.write(scope, async (tx): Promise<BriefingActResult> => {
        const ctx = await ownerContext(tx, clock);
        // Collected again here, so the action applies only to something that is still due.
        const item = (await strategy.collect(ctx, tx)).find(
          (candidate) => candidate.key === input.itemKey && declared(strategy, candidate),
        );
        const entityId = item?.entity?.id ?? null;
        if (!item || (entityId !== null && !(await hydrateEntityViews(tx, [entityId])).has(entityId))) {
          return { status: (await recordedToday(tx, ctx, input.itemKey)) ? 'already_done' : 'gone' };
        }
        if (!item.actions.some((action) => action.id === input.actionId)) {
          throw new ValidationError('unknown_action', 'Aksi tidak dikenali');
        }
        if (!strategy.act) throw new Error(`Strategy ${strategy.id} offers actions but cannot run them`);
        // The insert waits for a concurrent twin and then does nothing, so one occurrence acts once.
        const { rows } = await sql`
          insert into public.briefing_actions (owner_id, day, item_key, strategy_id, action_id, entity_id, acted_at)
          values (${ctx.ownerId}, ${ctx.today}, ${item.key}, ${strategy.id}, ${input.actionId}, ${entityId}, ${ctx.now})
          on conflict do nothing returning item_key`.execute(sqlFor(tx));
        if (rows.length === 0) return { status: 'already_done' };
        await strategy.act(item, input.actionId, ctx, tx);
        return { status: 'done' };
      });
    },

    async digestCounts(scope) {
      const { composed, failed } = await compose(scope, { rediscover: false });
      const entries = composed.filter(({ notify }) => notify === 'digest').map(({ entry }) => entry);
      const counted = definitions.flatMap((section) => {
        const count = countIn(entries, section.id);
        return count > 0 ? [{ sectionId: section.id, label: labelOf(section), count }] : [];
      });
      const total = counted.reduce((sum, section) => sum + section.count, 0);
      // A failed strategy may have held the only items, so this is not an empty day.
      if (total === 0 && failed.size > 0) throw new Error('The briefing is incomplete: a strategy failed');
      return { total, sections: counted };
    },
  };
}

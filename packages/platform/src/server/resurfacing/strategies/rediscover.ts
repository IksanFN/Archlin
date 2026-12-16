import { sqlFor } from '@archlin/db/scoped';
import { defineResurfacingStrategy } from '@archlin/kernel';
import type { Ids, KindLookup, ResurfacingStrategy } from '@archlin/kernel';
import { sql } from 'kysely';
import {
  addDays,
  daysBetween,
  localDate,
  REDISCOVER_IDLE_DAYS,
  REDISCOVER_LIMIT,
  REDISCOVER_MIN_BACKLINKS,
  REDISCOVER_MUTE_DAYS,
} from '../../../contracts';
import { rediscoverReason } from '../copy';
import { pickRediscover, REDISCOVER_CANDIDATES_MAX } from '../rediscover-pick';
import { PLATFORM_SECTION_IDS } from '../sections';
import { actionsFor, unknownAction } from './items';

export const REDISCOVER_STRATEGY_ID = 'platform.rediscover';
const ID = REDISCOVER_STRATEGY_ID;

export function createRediscoverStrategy(deps: {
  kinds: Pick<KindLookup, 'treeableKinds'>;
  ids: Ids;
}): ResurfacingStrategy {
  const { kinds, ids } = deps;

  return defineResurfacingStrategy({
    id: ID,
    sections: [PLATFORM_SECTION_IDS.rediscover],

    async collect(ctx, tx) {
      const unseenSince = new Date(ctx.now.getTime() - REDISCOVER_IDLE_DAYS * 86_400_000);
      const { rows } = await sql<{
        id: string;
        kind: string;
        is_starred: boolean;
        scheduled: boolean;
        backlinks: number;
        last_viewed_at: Date | null;
        created_at: Date;
      }>`
        select e.id, e.kind, e.is_starred, s.scheduled, b.backlinks, e.last_viewed_at, e.created_at
        from public.entities e
        join public.spaces p on p.owner_id = e.owner_id and p.id = e.space_id and p.archived_at is null
        cross join lateral (
          select exists (
            select 1 from public.review_schedules r
            where r.owner_id = e.owner_id and r.entity_id = e.id and r.status = 'active'
          ) as scheduled
        ) s
        cross join lateral (
          select count(distinct l.source_id)::int as backlinks
          from public.links l
          join public.entities src on src.owner_id = l.owner_id and src.id = l.source_id and src.deleted_at is null
          where l.owner_id = e.owner_id and l.target_id = e.id and l.source_id <> e.id
        ) b
        where e.deleted_at is null
          and e.kind = any(${kinds.treeableKinds}::text[])
          and coalesce(e.last_viewed_at, e.created_at) < ${unseenSince}
          and (e.is_starred or s.scheduled or b.backlinks >= ${REDISCOVER_MIN_BACKLINKS})
          -- A mute is a done row, so it is matched by its date; a due schedule already puts the page in another section.
          and not exists (
            select 1 from public.review_schedules r
            where r.owner_id = e.owner_id and r.entity_id = e.id
              and ((r.origin = 'rediscover_mute' and r.due_on > ${ctx.today})
                or (r.status = 'active' and r.due_on <= ${ctx.today}))
          )
          and not exists (
            select 1 from public.briefing_actions a
            where a.owner_id = e.owner_id and a.entity_id = e.id and a.day = ${ctx.today}
          )
        order by e.id
        limit ${REDISCOVER_CANDIDATES_MAX}`.execute(sqlFor(tx));

      const kindOf = new Map(rows.map((row) => [row.id, row.kind]));
      const candidates = rows.map((row) => ({
        entityId: row.id,
        starred: row.is_starred,
        scheduled: row.scheduled,
        backlinks: row.backlinks,
        lastViewedAt: row.last_viewed_at,
        createdAt: row.created_at,
      }));
      return pickRediscover(candidates, ctx.today, REDISCOVER_LIMIT).map((picked) => ({
        key: `rediscover:${picked.entityId}:${ctx.today}`,
        strategyId: ID,
        entity: { id: picked.entityId, kind: kindOf.get(picked.entityId) ?? '' },
        section: PLATFORM_SECTION_IDS.rediscover,
        reason: rediscoverReason({
          starred: picked.starred,
          scheduled: picked.scheduled,
          backlinks: picked.backlinks,
          idleDays:
            picked.lastViewedAt === null
              ? null
              : daysBetween(localDate(picked.lastViewedAt, ctx.timezone), ctx.today),
        }),
        priority: 0,
        actions: actionsFor('mute'),
        notify: 'none',
      }));
    },

    async act(item, actionId, ctx, tx) {
      if (actionId !== 'mute') throw unknownAction();
      if (!item.entity) throw new Error(`Rediscover item without an entity: ${item.key}`);
      await sql`
        insert into public.review_schedules as s
          (id, owner_id, entity_id, origin, mode, due_on, notify, status, created_at, updated_at)
        values (${ids.uuidv7()}, ${ctx.ownerId}, ${item.entity.id}, 'rediscover_mute', 'once',
                ${addDays(ctx.today, REDISCOVER_MUTE_DAYS)}, false, 'done', ${ctx.now}, ${ctx.now})
        on conflict (owner_id, entity_id, origin) do update
        set due_on = excluded.due_on, updated_at = excluded.updated_at
        where s.due_on <= ${ctx.today}`.execute(sqlFor(tx));
    },
  });
}

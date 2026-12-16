import { NotFoundError } from '@archlin/kernel';
import { briefingActInputSchema, entityIdInputSchema } from '@archlin/platform/contracts';
import type { Briefing, BriefingActResult, BriefingBadge } from '@archlin/platform/contracts';
import { hydrateEntityViews } from '@archlin/platform/server';
import { z } from 'zod';
import { getContainer } from '~/server/container';
import { authedFn, strictInput } from '~/server/fn';

export const briefingFn = authedFn
  .validator(strictInput(z.strictObject({})))
  .handler(({ context }): Promise<Briefing> => getContainer().briefing.get(context.auth.scope));

export const briefingActFn = authedFn
  .validator(strictInput(briefingActInputSchema))
  .handler(({ data, context }): Promise<BriefingActResult> => getContainer().briefing.act(context.auth.scope, data));

export const briefingBadgeFn = authedFn
  .validator(strictInput(z.strictObject({})))
  .handler(({ context }): Promise<BriefingBadge> => getContainer().briefing.badge(context.auth.scope));

// Where an opaque notification link leads; a page in Trash has no location.
export const entityLocationFn = authedFn
  .validator(strictInput(entityIdInputSchema))
  .handler(({ data, context }): Promise<{ entityId: string; spaceSlug: string }> => {
    const { uow } = getContainer();
    return uow.read(context.auth.scope, async (tx) => {
      const view = (await hydrateEntityViews(tx, [data.entityId])).values().next().value;
      if (!view) throw new NotFoundError('entity_not_found', 'Entitas tidak ditemukan');
      return { entityId: view.id, spaceSlug: view.spaceSlug };
    });
  });

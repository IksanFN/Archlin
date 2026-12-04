import { recordSearchInputSchema, searchInputSchema } from '@archlin/platform/contracts';
import type { SearchResponse, SearchScope } from '@archlin/platform/contracts';
import { z } from 'zod';
import { getContainer } from '~/server/container';
import { authedFn, strictInput } from '~/server/fn';

export const searchFn = authedFn
  .validator(strictInput(searchInputSchema))
  .handler(({ data, context }): Promise<SearchResponse> => {
    const { search } = getContainer();
    return search.search(context.auth.scope, data);
  });

export const recordSearchFn = authedFn
  .validator(strictInput(recordSearchInputSchema))
  .handler(({ data, context }): Promise<{ ok: true }> => {
    const { uow, search } = getContainer();
    return uow.write(context.auth.scope, async (tx) => {
      await search.recordQuery(tx, data.q);
      return { ok: true };
    });
  });

export const clearSearchHistoryFn = authedFn
  .validator(strictInput(z.strictObject({})))
  .handler(({ context }): Promise<{ removed: number }> => {
    const { uow, search } = getContainer();
    return uow.write(context.auth.scope, async (tx) => ({ removed: await search.clearHistory(tx) }));
  });

export const searchScopesFn = authedFn
  .validator(strictInput(z.strictObject({})))
  .handler((): SearchScope[] => {
    return getContainer().search.scopes();
  });

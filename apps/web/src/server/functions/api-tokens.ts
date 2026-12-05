import { apiTokenIdInputSchema, createApiTokenInputSchema } from '@archlin/platform/contracts';
import type { ApiTokenSummary, CreatedApiToken } from '@archlin/platform/contracts';
import { z } from 'zod';
import { getContainer } from '~/server/container';
import { authedFn, strictInput } from '~/server/fn';
import { getRequestMeta } from '~/server/request-meta';

export const apiTokensFn = authedFn
  .validator(strictInput(z.strictObject({})))
  .handler(({ context }): Promise<readonly ApiTokenSummary[]> => getContainer().apiTokens.list(context.auth));

export const createApiTokenFn = authedFn
  .validator(strictInput(createApiTokenInputSchema))
  .handler(({ data, context }): Promise<CreatedApiToken> => getContainer().apiTokens.create(context.auth, data, getRequestMeta()));

export const revokeApiTokenFn = authedFn
  .validator(strictInput(apiTokenIdInputSchema))
  .handler(async ({ data, context }): Promise<{ status: 'revoked' }> => {
    await getContainer().apiTokens.revoke(context.auth, data, getRequestMeta());
    return { status: 'revoked' };
  });

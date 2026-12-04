import { deliveryRefInputSchema, embeddingRefInputSchema } from '@archlin/platform/contracts';
import type { SystemStatus } from '@archlin/platform/contracts';
import { z } from 'zod';
import { getContainer } from '~/server/container';
import { authedFn, strictInput } from '~/server/fn';

export const systemStatusFn = authedFn
  .validator(strictInput(z.strictObject({})))
  .handler(({ context }): Promise<SystemStatus> => {
    return getContainer().systemStatus.read(context.auth.scope);
  });

export const retryDeliveryFn = authedFn
  .validator(strictInput(deliveryRefInputSchema))
  .handler(({ data, context }): Promise<{ ok: true }> => {
    const { uow, systemStatus } = getContainer();
    return uow.write(context.auth.scope, async (tx) => {
      await systemStatus.retryDelivery(tx, data);
      return { ok: true };
    });
  });

export const dismissDeliveryFn = authedFn
  .validator(strictInput(deliveryRefInputSchema))
  .handler(({ data, context }): Promise<{ ok: true }> => {
    const { uow, systemStatus } = getContainer();
    return uow.write(context.auth.scope, async (tx) => {
      await systemStatus.dismissDelivery(tx, data);
      return { ok: true };
    });
  });

export const retryEmbeddingFn = authedFn
  .validator(strictInput(embeddingRefInputSchema))
  .handler(({ data, context }): Promise<{ ok: true }> => {
    const { uow, systemStatus } = getContainer();
    return uow.write(context.auth.scope, async (tx) => {
      await systemStatus.retryEmbedding(tx, data);
      return { ok: true };
    });
  });

export const retryAllFailuresFn = authedFn
  .validator(strictInput(z.strictObject({})))
  .handler(({ context }): Promise<{ deliveries: number; embeddings: number }> => {
    const { uow, systemStatus } = getContainer();
    return uow.write(context.auth.scope, (tx) => systemStatus.retryAllFailures(tx));
  });

export const reindexAllFn = authedFn
  .validator(strictInput(z.strictObject({})))
  .handler(({ context }): Promise<{ documents: number }> => {
    const { uow, systemStatus } = getContainer();
    return uow.write(context.auth.scope, (tx) => systemStatus.reindexAll(tx));
  });

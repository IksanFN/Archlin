import { quickCaptureInputSchema } from '@archlin/platform/contracts';
import type { CaptureReceipt, InboxBadge } from '@archlin/platform/contracts';
import { z } from 'zod';
import { getContainer } from '~/server/container';
import { authedFn, strictInput } from '~/server/fn';

const noInput = strictInput(z.strictObject({}));

export const quickCaptureFn = authedFn
  .validator(strictInput(quickCaptureInputSchema))
  .handler(
    ({ data, context }): Promise<CaptureReceipt> =>
      getContainer().capture.capture(context.auth.scope, { ...data, sourceAdapter: 'quick', files: [] }),
  );

export const inboxBadgeFn = authedFn.validator(noInput).handler(({ context }): Promise<InboxBadge> => {
  const { uow, capture } = getContainer();
  return uow.read(context.auth.scope, (tx) => capture.badge(tx));
});

export const captureSourceLabelsFn = authedFn.validator(noInput).handler(({ context }): Promise<string[]> => {
  const { uow, capture } = getContainer();
  return uow.read(context.auth.scope, (tx) => capture.sourceLabels(tx));
});

import {
  inboxItemIdInputSchema,
  inboxListInputSchema,
  quickCaptureInputSchema,
  snoozeInputSchema,
  triageInputSchema,
  updateSourceInputSchema,
} from '@archlin/platform/contracts';
import type { CaptureReceipt, CaptureSuggestions, InboxBadge, InboxItemView, InboxPage, TriageResult } from '@archlin/platform/contracts';
import { z } from 'zod';
import { getContainer } from '~/server/container';
import { authedFn, strictInput } from '~/server/fn';

export const quickCaptureFn = authedFn
  .validator(strictInput(quickCaptureInputSchema))
  .handler(
    ({ data, context }): Promise<CaptureReceipt> =>
      getContainer().capture.capture(context.auth.scope, { ...data, sourceAdapter: 'quick', files: [], relabelOnResend: true }),
  );

export const inboxBadgeFn = authedFn.validator(strictInput(z.strictObject({}))).handler(({ context }): Promise<InboxBadge> => {
  const { uow, capture } = getContainer();
  return uow.read(context.auth.scope, (tx) => capture.badge(tx));
});

export const captureSourceLabelsFn = authedFn.validator(strictInput(z.strictObject({}))).handler(({ context }): Promise<string[]> => {
  const { uow, capture } = getContainer();
  return uow.read(context.auth.scope, (tx) => capture.sourceLabels(tx));
});

export const inboxItemFn = authedFn
  .validator(strictInput(inboxItemIdInputSchema))
  .handler(({ data, context }): Promise<InboxItemView> => {
    const { uow, capture } = getContainer();
    return uow.read(context.auth.scope, (tx) => capture.item(tx, data.inboxItemId));
  });

export const updateCaptureSourceFn = authedFn
  .validator(strictInput(updateSourceInputSchema))
  .handler(({ data, context }): Promise<InboxItemView> => {
    const { uow, capture } = getContainer();
    return uow.write(context.auth.scope, (tx) => capture.updateSource(tx, data));
  });

export const inboxListFn = authedFn
  .validator(strictInput(inboxListInputSchema))
  .handler(({ data, context }): Promise<InboxPage> => {
    const { uow, capture } = getContainer();
    return uow.read(context.auth.scope, (tx) => capture.list(tx, data));
  });

export const snoozeInboxItemFn = authedFn
  .validator(strictInput(snoozeInputSchema))
  .handler(({ data, context }): Promise<InboxItemView> => {
    const { uow, capture } = getContainer();
    return uow.write(context.auth.scope, (tx) => capture.snooze(tx, data));
  });

export const discardInboxItemFn = authedFn
  .validator(strictInput(inboxItemIdInputSchema))
  .handler(({ data, context }): Promise<InboxItemView> => {
    const { uow, capture } = getContainer();
    return uow.write(context.auth.scope, (tx) => capture.discard(tx, data));
  });

export const restoreInboxItemFn = authedFn
  .validator(strictInput(inboxItemIdInputSchema))
  .handler(({ data, context }): Promise<InboxItemView> => {
    const { uow, capture } = getContainer();
    return uow.write(context.auth.scope, (tx) => capture.restore(tx, data));
  });

// Both open their own transactions in the service, so there is no unit of work here.
export const captureSuggestionsFn = authedFn
  .validator(strictInput(inboxItemIdInputSchema))
  .handler(({ data, context }): Promise<CaptureSuggestions> => getContainer().capture.suggestions(context.auth.scope, data));

export const triageInboxItemFn = authedFn
  .validator(strictInput(triageInputSchema))
  .handler(({ data, context }): Promise<TriageResult> => getContainer().capture.triage(context.auth.scope, data));

import {
  addTriggerInputSchema,
  contextPanelInputSchema,
  entityIdInputSchema,
  inboxContextInputSchema,
  triggerIdInputSchema,
} from '@archlin/platform/contracts';
import type { ContextPanel, ContextTriggerView } from '@archlin/platform/contracts';
import { getContainer } from '~/server/container';
import { authedFn, strictInput } from '~/server/fn';

export const contextPanelFn = authedFn
  .validator(strictInput(contextPanelInputSchema))
  .handler(({ data, context }): Promise<ContextPanel> => getContainer().contextPanel.forEntity(context.auth.scope, data.entityId));

export const inboxContextFn = authedFn
  .validator(strictInput(inboxContextInputSchema))
  .handler(async ({ data, context }): Promise<ContextPanel> => {
    const { uow, capture, contextPanel } = getContainer();
    // The panel opens its own transactions, so the text is read first.
    const item = await uow.read(context.auth.scope, (tx) => capture.item(tx, data.inboxItemId));
    return contextPanel.forText(context.auth.scope, item.rawText);
  });

export const pageTriggersFn = authedFn
  .validator(strictInput(entityIdInputSchema))
  .handler(({ data, context }): Promise<ContextTriggerView[]> => {
    const { uow, triggers } = getContainer();
    return uow.read(context.auth.scope, (tx) => triggers.forEntity(tx, data.entityId));
  });

export const addTriggerFn = authedFn
  .validator(strictInput(addTriggerInputSchema))
  .handler(({ data, context }): Promise<ContextTriggerView> => {
    const { uow, triggers } = getContainer();
    return uow.write(context.auth.scope, (tx) => triggers.add(tx, data));
  });

export const removeTriggerFn = authedFn
  .validator(strictInput(triggerIdInputSchema))
  .handler(({ data, context }): Promise<{ removed: true }> => {
    const { uow, triggers } = getContainer();
    return uow.write(context.auth.scope, async (tx) => {
      await triggers.remove(tx, data);
      return { removed: true };
    });
  });

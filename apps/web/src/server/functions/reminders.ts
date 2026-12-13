import { entitySchedulesInputSchema, setReminderInputSchema } from '@archlin/platform/contracts';
import type { ScheduleView } from '@archlin/platform/contracts';
import { getContainer } from '~/server/container';
import { authedFn, strictInput } from '~/server/fn';

export const pageSchedulesFn = authedFn
  .validator(strictInput(entitySchedulesInputSchema))
  .handler(({ data, context }): Promise<ScheduleView[]> => {
    const { uow, schedules } = getContainer();
    return uow.read(context.auth.scope, (tx) => schedules.forEntity(tx, data.entityId));
  });

export const setPageReminderFn = authedFn
  .validator(strictInput(setReminderInputSchema))
  .handler(({ data, context }): Promise<ScheduleView[]> => {
    const { uow, schedules } = getContainer();
    return uow.write(context.auth.scope, (tx) => schedules.setReminder(tx, data));
  });

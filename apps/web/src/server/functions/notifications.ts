import { systemIds } from '@archlin/kernel';
import {
  notificationSettingsInputSchema,
  pushDeviceIdInputSchema,
  pushEndpointInputSchema,
  pushSubscribeInputSchema,
  testStatusInputSchema,
} from '@archlin/platform/contracts';
import type { DeliveryStatusView, NotificationScreen, NotificationSettings, PushDeviceView } from '@archlin/platform/contracts';
import { createIntent, deliveryStatus, NOTIFICATION_COPY, NOTIFICATION_TTL_SECONDS } from '@archlin/platform/server';
import { z } from 'zod';
import { getContainer } from '~/server/container';
import { authedFn, strictInput } from '~/server/fn';
import { getRequestMeta } from '~/server/request-meta';

export const notificationScreenFn = authedFn
  .validator(strictInput(z.strictObject({})))
  .handler(({ context }): Promise<NotificationScreen> => {
    const { uow, notificationSettings, pushSubscriptions, env } = getContainer();
    return uow.read(context.auth.scope, async (tx) => ({
      settings: await notificationSettings.get(tx),
      devices: await pushSubscriptions.list(tx),
      server: await notificationSettings.serverChannels(tx),
      vapidPublicKey: env.vapidPublicKey,
    }));
  });

export const updateNotificationSettingsFn = authedFn
  .validator(strictInput(notificationSettingsInputSchema))
  .handler(({ data, context }): Promise<NotificationSettings> => {
    const { uow, notificationSettings } = getContainer();
    return uow.write(context.auth.scope, (tx) => notificationSettings.update(tx, data));
  });

export const subscribePushFn = authedFn
  .validator(strictInput(pushSubscribeInputSchema))
  .handler(({ data, context }): Promise<PushDeviceView> => {
    const { uow, pushSubscriptions } = getContainer();
    const { userAgent } = getRequestMeta();
    return uow.write(context.auth.scope, (tx) => pushSubscriptions.subscribe(tx, data, userAgent));
  });

export const unsubscribePushFn = authedFn
  .validator(strictInput(pushEndpointInputSchema))
  .handler(({ data, context }): Promise<{ removed: true }> => {
    const { uow, pushSubscriptions } = getContainer();
    return uow.write(context.auth.scope, async (tx) => {
      await pushSubscriptions.unsubscribe(tx, data);
      return { removed: true };
    });
  });

export const removePushDeviceFn = authedFn
  .validator(strictInput(pushDeviceIdInputSchema))
  .handler(({ data, context }): Promise<{ removed: true }> => {
    const { uow, pushSubscriptions } = getContainer();
    return uow.write(context.auth.scope, async (tx) => {
      await pushSubscriptions.remove(tx, data);
      return { removed: true };
    });
  });

// The web has no way out and no signing key: it records the decision and the worker sends it.
export const sendTestNotificationFn = authedFn
  .validator(strictInput(z.strictObject({})))
  .handler(({ context }): Promise<{ itemKey: string; targets: number }> => {
    const { uow, clock } = getContainer();
    const itemKey = `test:${systemIds.uuidv7()}`;
    return uow.write(context.auth.scope, async (tx) => {
      const { targets } = await createIntent(
        tx,
        {
          itemKey,
          kind: 'test',
          title: NOTIFICATION_COPY.testTitle,
          body: NOTIFICATION_COPY.testBody,
          url: '/settings/notifications',
          ttlSeconds: NOTIFICATION_TTL_SECONDS.test,
          deliverAfter: clock.now(),
          channels: ['webpush'],
        },
        { ids: systemIds, clock },
      );
      return { itemKey, targets };
    });
  });

export const testNotificationStatusFn = authedFn
  .validator(strictInput(testStatusInputSchema))
  .handler(({ data, context }): Promise<DeliveryStatusView[]> => {
    const { uow } = getContainer();
    return uow.read(context.auth.scope, (tx) => deliveryStatus(tx, data.itemKey));
  });

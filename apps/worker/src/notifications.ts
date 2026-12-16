import type { DeliveryChannelId } from '@archlin/platform/contracts';
import { createEmailChannel, createWebPushChannel } from '@archlin/platform/server';
import type { DeliveryChannel } from '@archlin/platform/server';
import type { WorkerEnv } from './env';

const WEB_PUSH_TIMEOUT_MS = 10_000;

// A channel exists only when its settings are complete; the heartbeat reports which ones do.
export function createDeliveryChannels(
  env: Pick<WorkerEnv, 'webPush' | 'smtp' | 'publicOrigin' | 'egressProxy'>,
): Map<DeliveryChannelId, DeliveryChannel> {
  const { webPush, smtp, publicOrigin, egressProxy: proxy } = env;
  const channels = new Map<DeliveryChannelId, DeliveryChannel>();
  if (webPush) channels.set('webpush', createWebPushChannel({ ...webPush, proxy, timeoutMs: WEB_PUSH_TIMEOUT_MS }));
  if (smtp && publicOrigin !== null) channels.set('email', createEmailChannel({ ...smtp, publicOrigin, proxy }));
  return channels;
}

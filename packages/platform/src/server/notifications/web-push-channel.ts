import { createHash } from 'node:crypto';
import webpush from 'web-push';
import type { RequestOptions } from 'web-push';
import { isAllowedPushEndpoint } from '../../contracts';
import type { DeliveryChannel, DeliveryMessage, DeliveryResult, DeliveryTarget } from './channel';

export interface WebPushConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
  proxy: string | null;
  timeoutMs: number;
}

export type WebPushSend = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: RequestOptions,
) => Promise<{ statusCode: number }>;

// The push service keeps one waiting message per topic, so a resend replaces instead of stacking.
export function webPushTopic(itemKey: string): string {
  return createHash('sha256').update(itemKey).digest('base64url').slice(0, 32);
}

const failed = (error: Exclude<DeliveryResult, { status: 'sent' | 'gone' }>['error']): DeliveryResult => ({
  status: 'failed',
  error,
});

function resultOfStatus(statusCode: number): DeliveryResult {
  if (statusCode >= 200 && statusCode < 300) return { status: 'sent' };
  if (statusCode === 404 || statusCode === 410) return { status: 'gone' };
  if (statusCode === 413) return failed('payload_too_large');
  if (statusCode === 429) return failed('rate_limited');
  if (statusCode === 401 || statusCode === 403) return failed('auth_failed');
  return failed(statusCode >= 500 ? 'server_error' : 'rejected');
}

function resultOfError(error: unknown): DeliveryResult {
  if (error instanceof webpush.WebPushError) return resultOfStatus(error.statusCode);
  if (!(error instanceof Error)) return failed('network');
  const code = 'code' in error ? error.code : undefined;
  // The library's own socket timeout carries no code.
  const timedOut = code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || error.message === 'Socket timeout';
  return failed(timedOut ? 'timeout' : 'network');
}

export function createWebPushChannel(
  config: WebPushConfig,
  send: WebPushSend = (subscription, payload, options) => webpush.sendNotification(subscription, payload, options),
): DeliveryChannel {
  async function deliver(target: DeliveryTarget, message: DeliveryMessage): Promise<DeliveryResult> {
    if (target.channel !== 'webpush') return failed('channel_unavailable');
    if (!isAllowedPushEndpoint(target.endpoint)) return failed('endpoint_not_allowed');
    const options: RequestOptions = {
      vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey },
      TTL: message.ttlSeconds,
      urgency: 'normal',
      topic: webPushTopic(message.itemKey),
      timeout: config.timeoutMs,
      ...(config.proxy === null ? {} : { proxy: config.proxy }),
    };
    const payload = JSON.stringify({ title: message.title, body: message.body, url: message.url, tag: message.tag });
    try {
      // Normalised: the library parses the URL with a different parser than the allowlist does.
      const subscription = { endpoint: new URL(target.endpoint).href, keys: { p256dh: target.p256dh, auth: target.auth } };
      return resultOfStatus((await send(subscription, payload, options)).statusCode);
    } catch (error) {
      return resultOfError(error);
    }
  }

  return { id: 'webpush', deliver };
}

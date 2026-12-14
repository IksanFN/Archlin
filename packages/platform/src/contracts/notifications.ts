import { z } from 'zod';
import { timeOfDaySchema } from './resurfacing';

export const DELIVERY_CHANNELS = ['webpush', 'email'] as const;
export type DeliveryChannelId = (typeof DELIVERY_CHANNELS)[number];

// The only hosts a subscription may point the server at (spec 13.4 K6).
export const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'] as const;
export const PUSH_HOST_SUFFIXES = ['.notify.windows.com'] as const;

export function isAllowedPushEndpoint(endpoint: string): boolean {
  // The parser forgives leading blanks and odd slashes; the stored value must not rely on that.
  if (!endpoint.startsWith('https://')) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '' || (url.port !== '' && url.port !== '443')) return false;
  const host = url.hostname;
  return (
    (PUSH_HOSTS as readonly string[]).includes(host) ||
    PUSH_HOST_SUFFIXES.some((suffix) => host.length > suffix.length && host.endsWith(suffix))
  );
}

const PUSH_PUBLIC_KEY = /^[A-Za-z0-9_-]{87}$/;
const PUSH_AUTH_SECRET = /^[A-Za-z0-9_-]{22}$/;

// atob, not Buffer: the browser validates with the same rule.
const firstByte = (base64url: string): number => atob(base64url.slice(0, 4).replaceAll('-', '+').replaceAll('_', '/')).charCodeAt(0);

// An uncompressed P-256 point: 65 bytes starting 0x04.
export function isPushPublicKey(value: string): boolean {
  return PUSH_PUBLIC_KEY.test(value) && firstByte(value) === 0x04;
}

export function isPushAuthSecret(value: string): boolean {
  return PUSH_AUTH_SECRET.test(value);
}

const endpoint = z.string().max(2048);

export const pushSubscribeInputSchema = z.strictObject({
  endpoint: endpoint.refine(isAllowedPushEndpoint, 'push_endpoint_not_allowed'),
  p256dh: z.string().refine(isPushPublicKey, 'invalid_push_key'),
  auth: z.string().refine(isPushAuthSecret, 'invalid_push_key'),
});
export type PushSubscribeInput = z.infer<typeof pushSubscribeInputSchema>;

// Removing needs no allowlist: an endpoint that is not stored matches nothing.
export const pushEndpointInputSchema = z.strictObject({ endpoint });
export const pushDeviceIdInputSchema = z.strictObject({ deviceId: z.uuid() });

export const notificationSettingsInputSchema = z
  .strictObject({
    digestTime: timeOfDaySchema,
    quietStart: timeOfDaySchema,
    quietEnd: timeOfDaySchema,
    skipWeekends: z.boolean(),
    channels: z
      .array(z.enum(DELIVERY_CHANNELS))
      .max(DELIVERY_CHANNELS.length)
      .refine((list) => new Set(list).size === list.length, 'duplicate_channel'),
    emailTo: z.email().max(320).nullable(),
  })
  .superRefine(({ channels, emailTo }, ctx) => {
    if (channels.includes('email') && emailTo === null) {
      ctx.addIssue({ code: 'custom', path: ['emailTo'], message: 'email_required' });
    }
  });
export type NotificationSettingsInput = z.infer<typeof notificationSettingsInputSchema>;

export const testStatusInputSchema = z.strictObject({ itemKey: z.string().regex(/^test:[0-9a-f-]{36}$/) });

export type DeliveryStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'gone' | 'unknown';

export interface NotificationSettings {
  timezone: string;
  digestTime: string;
  quietStart: string;
  quietEnd: string;
  skipWeekends: boolean;
  channels: DeliveryChannelId[];
  emailTo: string | null;
}

export interface PushDeviceView {
  id: string;
  userAgent: string | null;
  createdAt: string;
  lastSuccessAt: string | null;
  // SHA-256 of the endpoint in hex: the browser compares its own to find its row.
  endpointHash: string;
}

export interface ServerChannels {
  webpush: boolean;
  email: boolean;
  workerSeenAt: string | null;
  // No heartbeat for longer than the worker would ever miss, by the server clock.
  workerStale: boolean;
}

export interface NotificationScreen {
  settings: NotificationSettings;
  devices: PushDeviceView[];
  server: ServerChannels;
  vapidPublicKey: string | null;
}

export interface DeliveryStatusView {
  channel: DeliveryChannelId;
  targetId: string;
  status: DeliveryStatus;
  error: string | null;
}

import type { DeliveryChannelId } from '../../contracts';

export interface DeliveryMessage {
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly tag: string;
  readonly itemKey: string;
  readonly ttlSeconds: number;
}

export type DeliveryTarget =
  | { readonly channel: 'webpush'; readonly id: string; readonly endpoint: string; readonly p256dh: string; readonly auth: string }
  | { readonly channel: 'email'; readonly id: 'email'; readonly to: string };

export type DeliveryErrorCode =
  | 'timeout'
  | 'network'
  // The session ended without a reply, so the other side may have the message.
  | 'connection_lost'
  | 'rejected'
  | 'rate_limited'
  | 'server_error'
  | 'auth_failed'
  | 'endpoint_not_allowed'
  | 'payload_too_large'
  | 'channel_disabled'
  | 'channel_unavailable'
  | 'lease_expired';

export type DeliveryResult =
  | { readonly status: 'sent' }
  | { readonly status: 'failed'; readonly error: DeliveryErrorCode }
  | { readonly status: 'gone' };

export interface DeliveryChannel {
  readonly id: DeliveryChannelId;
  // Never throws: every transport error becomes a result (spec 16.5).
  deliver(target: DeliveryTarget, message: DeliveryMessage): Promise<DeliveryResult>;
}

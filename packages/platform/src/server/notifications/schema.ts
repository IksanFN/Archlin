import type { Generated } from 'kysely';

type NotificationChannelId = 'webpush' | 'email';

export interface PushSubscriptionsTable {
  id: string;
  owner_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  created_at: Date;
  last_success_at: Date | null;
}

export interface NotificationIntentsTable {
  owner_id: string;
  item_key: string;
  kind: 'digest' | 'reminder' | 'test' | 'login';
  title: string;
  body: string;
  url: string;
  ttl_seconds: number;
  deliver_after: Date;
  created_at: Date;
}

export interface DeliveryLogTable {
  id: string;
  owner_id: string;
  item_key: string;
  channel: NotificationChannelId;
  target_id: string;
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'gone' | 'unknown';
  attempts: Generated<number>;
  // Null on a failed row means no further attempt.
  next_attempt_at: Date | null;
  lease_until: Date | null;
  error: string | null;
  sent_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface NotificationsDatabase {
  push_subscriptions: PushSubscriptionsTable;
  notification_intents: NotificationIntentsTable;
  delivery_log: DeliveryLogTable;
}

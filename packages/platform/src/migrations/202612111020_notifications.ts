import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

// Static statements only.
const OWNER = `nullif(current_setting('app.owner_id', true), '')::uuid`;

// An intent is what to send; delivery_log tracks each target apart, so one device failing does not resend to the rest.
const STATEMENTS = [
  `CREATE TABLE public.push_subscriptions (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    endpoint text NOT NULL CHECK (endpoint ~ '^https://' AND char_length(endpoint) <= 2048),
    p256dh text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
    auth text NOT NULL CHECK (auth ~ '^[A-Za-z0-9_-]{22}$'),
    user_agent text CHECK (char_length(user_agent) <= 512),
    created_at timestamptz NOT NULL,
    last_success_at timestamptz,
    CONSTRAINT push_subscriptions_owner_id_uk UNIQUE (owner_id, id),
    CONSTRAINT push_subscriptions_endpoint_uk UNIQUE (owner_id, endpoint)
  )`,

  // The url is plain path segments: a browser reads '/\host' or '/<tab>/host' as another site.
  `CREATE TABLE public.notification_intents (
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    item_key text NOT NULL CHECK (item_key ~ '^[a-z][a-zA-Z0-9]*:[A-Za-z0-9:_-]{1,150}$'),
    kind text NOT NULL CHECK (kind IN ('digest', 'reminder', 'test', 'login')),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 200),
    url text NOT NULL CHECK (url ~ '^/([A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*)?$' AND char_length(url) <= 200),
    ttl_seconds int NOT NULL CHECK (ttl_seconds BETWEEN 60 AND 86400),
    deliver_after timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (owner_id, item_key)
  )`,
  `CREATE INDEX notification_intents_kind_created_idx ON public.notification_intents (owner_id, kind, created_at DESC)`,

  // A failed row without next_attempt_at is final.
  `CREATE TABLE public.delivery_log (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    item_key text NOT NULL,
    channel text NOT NULL CHECK (channel IN ('webpush', 'email')),
    target_id text NOT NULL CHECK (char_length(target_id) <= 64),
    status text NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'gone', 'unknown')),
    attempts int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 4),
    next_attempt_at timestamptz,
    lease_until timestamptz,
    error text CHECK (error ~ '^[a-z_]{1,40}$'),
    sent_at timestamptz,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT delivery_log_target_uk UNIQUE (owner_id, item_key, channel, target_id),
    CONSTRAINT delivery_log_intent_fk FOREIGN KEY (owner_id, item_key)
      REFERENCES public.notification_intents (owner_id, item_key) ON DELETE CASCADE,
    CONSTRAINT delivery_log_lease_state CHECK ((status = 'sending') = (lease_until IS NOT NULL)),
    CONSTRAINT delivery_log_sent_state CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
    CONSTRAINT delivery_log_pending_state CHECK (status <> 'pending' OR next_attempt_at IS NOT NULL)
  )`,
  `CREATE INDEX delivery_log_due_idx ON public.delivery_log (owner_id, next_attempt_at) WHERE status IN ('pending', 'failed')`,
  `CREATE INDEX delivery_log_lease_idx ON public.delivery_log (owner_id, lease_until) WHERE status = 'sending'`,

  `ALTER TABLE public.user_settings
    ADD CONSTRAINT user_settings_channels_check CHECK (channels_enabled <@ ARRAY['webpush', 'email']::text[]),
    ADD CONSTRAINT user_settings_email_check CHECK (email_to IS NULL OR char_length(email_to) BETWEEN 3 AND 320)`,
  `ALTER TABLE public.worker_status
    ADD COLUMN notify_channels text[] NOT NULL DEFAULT '{}'
      CONSTRAINT worker_status_notify_channels_check CHECK (notify_channels <@ ARRAY['webpush', 'email']::text[])`,

  ...['push_subscriptions', 'notification_intents', 'delivery_log'].flatMap((table) => [
    `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`,
    `CREATE POLICY ${table}_owner ON public.${table} FOR ALL TO cortex_app
       USING (owner_id = ${OWNER}) WITH CHECK (owner_id = ${OWNER})`,
  ]),

  `GRANT SELECT, INSERT, UPDATE, DELETE ON public.push_subscriptions TO cortex_app`,
  `GRANT SELECT, INSERT, DELETE ON public.notification_intents TO cortex_app`,
  `GRANT SELECT, INSERT, UPDATE, DELETE ON public.delivery_log TO cortex_app`,
];

export const notificationsMigration: Migration = {
  async up(db) {
    for (const statement of STATEMENTS) {
      await sql.raw(statement).execute(db);
    }
  },
};

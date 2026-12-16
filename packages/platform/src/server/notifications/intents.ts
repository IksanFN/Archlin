import { ownerOf, sqlFor } from '@archlin/db/scoped';
import type { Clock, Ids, ReadTx, WriteTx } from '@archlin/kernel';
import { sql } from 'kysely';
import type { DeliveryChannelId, DeliveryStatusView } from '../../contracts';
import type { NotificationIntentsTable } from './schema';

export type IntentKind = NotificationIntentsTable['kind'];

export interface NewIntent {
  itemKey: string;
  kind: IntentKind;
  title: string;
  body: string;
  url: string;
  ttlSeconds: number;
  deliverAfter: Date;
  channels: readonly DeliveryChannelId[];
}

export interface IntentOutcome {
  created: boolean;
  targets: number;
}

// The decision to notify: one intent per item key, with one pending row per place it has to reach.
export async function createIntent(tx: WriteTx, intent: NewIntent, deps: { ids: Ids; clock: Clock }): Promise<IntentOutcome> {
  const owner = ownerOf(tx);
  const now = deps.clock.now();
  const inserted = await sql`
    insert into public.notification_intents
      (owner_id, item_key, kind, title, body, url, ttl_seconds, deliver_after, created_at)
    values (${owner}, ${intent.itemKey}, ${intent.kind}, ${intent.title}, ${intent.body}, ${intent.url},
            ${intent.ttlSeconds}, ${intent.deliverAfter}, ${now})
    on conflict (owner_id, item_key) do nothing
    returning item_key`.execute(sqlFor(tx));
  if (inserted.rows.length === 0) return { created: false, targets: 0 };

  // A channel needs the intent, the owner and the worker to agree.
  const allowed = sql`
    select c.channel
    from public.user_settings s
    join public.worker_status w on w.id = 'worker'
    cross join lateral unnest(${[...intent.channels]}::text[]) as c(channel)
    where s.owner_id = ${owner}::uuid and c.channel = any(s.channels_enabled) and c.channel = any(w.notify_channels)`;
  const { rows: targets } = await sql<{ channel: DeliveryChannelId; target_id: string }>`
    with allowed as (${allowed})
    select 'webpush' as channel, p.id::text as target_id
    from public.push_subscriptions p
    where exists (select 1 from allowed where channel = 'webpush')
    union all
    select 'email', 'email'
    from public.user_settings s
    where s.owner_id = ${owner}::uuid and s.email_to is not null
      and exists (select 1 from allowed where channel = 'email')`.execute(sqlFor(tx));
  if (targets.length === 0) return { created: true, targets: 0 };

  await sql`
    insert into public.delivery_log
      (id, owner_id, item_key, channel, target_id, status, next_attempt_at, created_at, updated_at)
    select t.id, ${owner}, ${intent.itemKey}, t.channel, t.target_id, 'pending', ${intent.deliverAfter}, ${now}, ${now}
    from unnest(
      ${targets.map(() => deps.ids.uuidv7())}::uuid[],
      ${targets.map((target) => target.channel)}::text[],
      ${targets.map((target) => target.target_id)}::text[]
    ) as t(id, channel, target_id)`.execute(sqlFor(tx));
  return { created: true, targets: targets.length };
}

export async function deliveryStatus(tx: ReadTx, itemKey: string): Promise<DeliveryStatusView[]> {
  const { rows } = await sql<{
    channel: DeliveryStatusView['channel'];
    target_id: string;
    status: DeliveryStatusView['status'];
    error: string | null;
  }>`
    select channel, target_id, status, error from public.delivery_log
    where item_key = ${itemKey}
    order by channel, target_id`.execute(sqlFor(tx));
  return rows.map((row) => ({ channel: row.channel, targetId: row.target_id, status: row.status, error: row.error }));
}

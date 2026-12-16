import { sqlFor } from '@archlin/db/scoped';
import type { Clock, Logger, OwnerScope, OwnerUnitOfWork } from '@archlin/kernel';
import { sql } from 'kysely';
import { quietDeferral } from '../../contracts';
import type { DeliveryChannelId } from '../../contracts';
import { DeadlineError, withDeadline } from '../search/deadline';
import type { PeriodicTask } from '../tasks';
import type { DeliveryChannel, DeliveryErrorCode, DeliveryMessage, DeliveryResult, DeliveryTarget } from './channel';
import type { IntentKind } from './intents';

export const DISPATCH_INTERVAL_MS = 5_000;
export const DISPATCH_BATCH = 20;
export const DELIVERY_LEASE_MS = 60_000;
export const DELIVERY_MAX_ATTEMPTS = 4;
export const DELIVERY_BACKOFF_MS = [60_000, 300_000, 900_000] as const;
// Web push may repeat after an unknown outcome (the device folds it by topic and tag); email may not (R28).
export const RESEND_AFTER_UNKNOWN: Readonly<Record<DeliveryChannelId, boolean>> = { webpush: true, email: false };

// A test answers a button press and a login alert is about security; the rest can wait out quiet hours.
const WAITS_OUT_QUIET_HOURS: ReadonlySet<IntentKind> = new Set(['digest', 'reminder']);

// An attempt is given up before its lease can be taken over.
const ATTEMPT_SHARE_OF_LEASE = 0.75;

export interface DispatchDeps {
  uow: OwnerUnitOfWork;
  clock: Clock;
  logger: Logger;
  channels: ReadonlyMap<DeliveryChannelId, DeliveryChannel>;
  leaseMs?: number;
  batchSize?: number;
}

export interface DispatchOutcome {
  sent: number;
  failed: number;
  gone: number;
  unknown: number;
  retried: number;
}

export interface ClaimedDelivery {
  id: string;
  channel: DeliveryChannelId;
  attempts: number;
  target: DeliveryTarget;
  message: DeliveryMessage;
}

export interface ClaimResult {
  claimed: ClaimedDelivery[];
  // Rows that ended here: nothing is left to send them to.
  disabled: number;
  gone: number;
}

interface DueRow {
  id: string;
  channel: DeliveryChannelId;
  target_id: string;
  item_key: string;
  attempts: number;
  kind: IntentKind;
  timezone: string;
  quiet_start: string;
  quiet_end: string;
  title: string;
  body: string;
  url: string;
  ttl_seconds: number;
  endpoint: string | null;
  p256dh: string | null;
  auth: string | null;
  email_to: string | null;
  enabled: boolean;
}

function targetOf(row: DueRow): DeliveryTarget | null {
  if (row.channel === 'email') {
    return row.email_to === null ? null : { channel: 'email', id: 'email', to: row.email_to };
  }
  const { endpoint, p256dh, auth } = row;
  if (endpoint === null || p256dh === null || auth === null) return null;
  return { channel: 'webpush', id: row.target_id, endpoint, p256dh, auth };
}

// A lease still held past its end means the sender died, so nobody knows whether the message left.
async function sweepExpiredLeases(deps: DispatchDeps, scope: OwnerScope): Promise<{ retried: number; unknown: number }> {
  const now = deps.clock.now();
  const resendable = Object.entries(RESEND_AFTER_UNKNOWN).flatMap(([channel, resend]) => (resend ? [channel] : []));
  const { rows } = await deps.uow.write(scope, (tx) =>
    sql<{ status: 'failed' | 'unknown' }>`
      update public.delivery_log d
      set status = case when r.again then 'failed' else 'unknown' end,
          next_attempt_at = case when r.again then ${now}::timestamptz end,
          lease_until = null, error = 'lease_expired', updated_at = ${now}
      from (
        select id, channel = any(${resendable}::text[]) and attempts < ${DELIVERY_MAX_ATTEMPTS} as again
        from public.delivery_log
        where status = 'sending' and lease_until < ${now}
        for update skip locked
      ) r
      where d.id = r.id
      returning d.status`.execute(sqlFor(tx)),
  );
  const retried = rows.filter((row) => row.status === 'failed').length;
  return { retried, unknown: rows.length - retried };
}

// Takes due rows under a lease. Sending happens after this commits, so no transaction is open during network calls.
export async function claimDeliveries(deps: DispatchDeps, scope: OwnerScope): Promise<ClaimResult> {
  const now = deps.clock.now();
  const leaseUntil = new Date(now.getTime() + (deps.leaseMs ?? DELIVERY_LEASE_MS));
  return deps.uow.write(scope, async (tx): Promise<ClaimResult> => {
    const db = sqlFor(tx);
    const { rows } = await sql<DueRow>`
      select d.id, d.channel, d.target_id, d.item_key, d.attempts, i.kind, i.title, i.body, i.url, i.ttl_seconds,
             s.timezone, to_char(s.quiet_start, 'HH24:MI') as quiet_start, to_char(s.quiet_end, 'HH24:MI') as quiet_end,
             p.endpoint, p.p256dh, p.auth, s.email_to, d.channel = any(s.channels_enabled) as enabled
      from public.delivery_log d
      join public.notification_intents i on i.owner_id = d.owner_id and i.item_key = d.item_key
      join public.user_settings s on s.owner_id = d.owner_id
      left join public.push_subscriptions p
        on d.channel = 'webpush' and p.owner_id = d.owner_id and p.id::text = d.target_id
      where d.status in ('pending', 'failed') and d.next_attempt_at <= ${now} and i.deliver_after <= ${now}
        and d.attempts < ${DELIVERY_MAX_ATTEMPTS}
        -- A reminder finished, moved or trashed since it was queued stays unsent.
        and (i.kind <> 'reminder' or exists (
          select 1 from public.review_schedules r
          join public.entities e on e.owner_id = r.owner_id and e.id = r.entity_id and e.deleted_at is null
          where r.owner_id = i.owner_id and r.status = 'active' and r.notify
            and i.item_key = 'once:' || r.id::text || ':' || to_char(r.due_on, 'YYYY-MM-DD')))
      order by d.next_attempt_at, d.id
      limit ${deps.batchSize ?? DISPATCH_BATCH}
      for update of d skip locked`.execute(db);

    const claimed: ClaimedDelivery[] = [];
    const disabled: string[] = [];
    const gone: string[] = [];
    const held: { id: string; until: Date }[] = [];
    for (const row of rows) {
      const target = targetOf(row);
      // An email address taken out of the settings turns that channel off just as the switch does.
      if (!row.enabled || (target === null && row.channel === 'email')) disabled.push(row.id);
      else if (target === null) gone.push(row.id);
      else {
        // Checked at send time too: a retry or a backlog can come due after the quiet hours began.
        const until = WAITS_OUT_QUIET_HOURS.has(row.kind)
          ? quietDeferral(now, row.timezone, { start: row.quiet_start, end: row.quiet_end })
          : now;
        if (until > now) {
          held.push({ id: row.id, until });
          continue;
        }
        claimed.push({
          id: row.id,
          channel: row.channel,
          attempts: row.attempts + 1,
          target,
          message: {
            title: row.title,
            body: row.body,
            url: row.url,
            tag: row.item_key,
            itemKey: row.item_key,
            ttlSeconds: row.ttl_seconds,
          },
        });
      }
    }

    if (disabled.length > 0) {
      await sql`
        update public.delivery_log
        set status = 'failed', error = 'channel_disabled', next_attempt_at = null, updated_at = ${now}
        where id = any(${disabled}::uuid[])`.execute(db);
    }
    if (gone.length > 0) {
      await sql`
        update public.delivery_log set status = 'gone', error = null, next_attempt_at = null, updated_at = ${now}
        where id = any(${gone}::uuid[])`.execute(db);
    }
    if (held.length > 0) {
      await sql`
        update public.delivery_log d set next_attempt_at = h.until, updated_at = ${now}
        from unnest(${held.map((row) => row.id)}::uuid[], ${held.map((row) => row.until)}::timestamptz[]) as h(id, until)
        where d.id = h.id`.execute(db);
    }
    if (claimed.length > 0) {
      await sql`
        update public.delivery_log
        set status = 'sending', attempts = attempts + 1, lease_until = ${leaseUntil}, updated_at = ${now}
        where id = any(${claimed.map((delivery) => delivery.id)}::uuid[])`.execute(db);
    }
    return { claimed, disabled: disabled.length, gone: gone.length };
  });
}

interface Recorded {
  status: 'sent' | 'gone' | 'unknown' | 'failed';
  error: DeliveryErrorCode | null;
  nextAttemptAt: Date | null;
}

function recordedAs(delivery: ClaimedDelivery, result: DeliveryResult, now: Date): Recorded {
  if (result.status !== 'failed') return { status: result.status, error: null, nextAttemptAt: null };
  const { error } = result;
  const ambiguous = error === 'timeout' || error === 'connection_lost';
  if (ambiguous && !RESEND_AFTER_UNKNOWN[delivery.channel]) return { status: 'unknown', error, nextAttemptAt: null };
  const wait = delivery.attempts < DELIVERY_MAX_ATTEMPTS ? DELIVERY_BACKOFF_MS[delivery.attempts - 1] : undefined;
  return { status: 'failed', error, nextAttemptAt: wait === undefined ? null : new Date(now.getTime() + wait) };
}

// Writes a result only while the claim it came from still holds; a row taken over by a sweep is left alone.
export async function recordResult(
  deps: DispatchDeps,
  scope: OwnerScope,
  delivery: ClaimedDelivery,
  result: DeliveryResult,
): Promise<keyof DispatchOutcome | null> {
  const now = deps.clock.now();
  const { status, error, nextAttemptAt } = recordedAs(delivery, result, now);
  return deps.uow.write(scope, async (tx) => {
    const db = sqlFor(tx);
    const { rows } = await sql`
      update public.delivery_log
      set status = ${status}, error = ${error}, next_attempt_at = ${nextAttemptAt}, lease_until = null,
          sent_at = ${status === 'sent' ? now : null}, updated_at = ${now}
      where id = ${delivery.id} and status = 'sending' and attempts = ${delivery.attempts}
      returning id`.execute(db);
    if (rows.length === 0) return null;
    if (delivery.target.channel === 'webpush') {
      if (status === 'sent') {
        await sql`update public.push_subscriptions set last_success_at = ${now} where id = ${delivery.target.id}`.execute(db);
      } else if (status === 'gone') {
        await sql`delete from public.push_subscriptions where id = ${delivery.target.id}`.execute(db);
      }
    }
    return status === 'failed' && nextAttemptAt !== null ? 'retried' : status;
  });
}

async function attempt(deps: DispatchDeps, delivery: ClaimedDelivery): Promise<DeliveryResult> {
  const channel = deps.channels.get(delivery.channel);
  if (!channel) return { status: 'failed', error: 'channel_unavailable' };
  try {
    const deadline = (deps.leaseMs ?? DELIVERY_LEASE_MS) * ATTEMPT_SHARE_OF_LEASE;
    return await withDeadline(channel.deliver(delivery.target, delivery.message), deadline);
  } catch (err) {
    // A channel never throws; this is the deadline, or an adapter breaking its promise.
    return { status: 'failed', error: err instanceof DeadlineError ? 'timeout' : 'network' };
  }
}

export async function dispatchOnce(deps: DispatchDeps, scope: OwnerScope): Promise<DispatchOutcome> {
  const swept = await sweepExpiredLeases(deps, scope);
  const { claimed, disabled, gone } = await claimDeliveries(deps, scope);
  const outcome: DispatchOutcome = { sent: 0, failed: disabled, gone, unknown: swept.unknown, retried: swept.retried };

  // Sent side by side so the whole batch takes one slow attempt, not their sum, and stays within its lease.
  await Promise.all(
    claimed.map(async (delivery) => {
      const result = await attempt(deps, delivery);
      // Codes and the channel only: an endpoint, an address or a payload must not reach the log.
      if (result.status === 'failed') {
        deps.logger.warn({ channel: delivery.channel, error: result.error }, 'notification delivery failed');
      }
      const recorded = await recordResult(deps, scope, delivery, result);
      if (recorded !== null) outcome[recorded] += 1;
    }),
  );

  if (Object.values(outcome).some((count) => count > 0)) deps.logger.info({ ...outcome }, 'notifications dispatched');
  return outcome;
}

export function createDispatchTask(deps: DispatchDeps): PeriodicTask {
  return {
    id: 'platform.notificationDispatch',
    intervalMs: DISPATCH_INTERVAL_MS,
    async run(scope) {
      await dispatchOnce(deps, scope);
    },
  };
}

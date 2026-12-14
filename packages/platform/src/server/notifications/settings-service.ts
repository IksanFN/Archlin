import { ownerOf, sqlFor } from '@archlin/db/scoped';
import type { Clock, ReadTx, WriteTx } from '@archlin/kernel';
import { sql } from 'kysely';
import { normalizeTime, WORKER_STALE_MS } from '../../contracts';
import type { DeliveryChannelId, NotificationSettings, NotificationSettingsInput, ServerChannels } from '../../contracts';

export interface NotificationSettingsService {
  get(tx: ReadTx): Promise<NotificationSettings>;
  update(tx: WriteTx, input: NotificationSettingsInput): Promise<NotificationSettings>;
  // What the worker said it can send; the web holds no sending credentials of its own.
  serverChannels(tx: ReadTx): Promise<ServerChannels>;
}

export function createNotificationSettingsService(deps: { clock: Clock }): NotificationSettingsService {
  async function get(tx: ReadTx): Promise<NotificationSettings> {
    const { rows } = await sql<{
      timezone: string;
      digest_time: string;
      quiet_start: string;
      quiet_end: string;
      skip_weekends: boolean;
      channels_enabled: DeliveryChannelId[];
      email_to: string | null;
    }>`
      select timezone, digest_time::text as digest_time, quiet_start::text as quiet_start,
             quiet_end::text as quiet_end, skip_weekends, channels_enabled, email_to
      from public.user_settings
      where owner_id = ${ownerOf(tx)}::uuid`.execute(sqlFor(tx));
    const row = rows[0];
    if (!row) throw new Error('The owner has no settings row');
    return {
      timezone: row.timezone,
      digestTime: normalizeTime(row.digest_time),
      quietStart: normalizeTime(row.quiet_start),
      quietEnd: normalizeTime(row.quiet_end),
      skipWeekends: row.skip_weekends,
      channels: row.channels_enabled,
      emailTo: row.email_to,
    };
  }

  return {
    get,

    async update(tx, input) {
      await sql`
        update public.user_settings
        set digest_time = ${input.digestTime}::time, quiet_start = ${input.quietStart}::time,
            quiet_end = ${input.quietEnd}::time, skip_weekends = ${input.skipWeekends},
            channels_enabled = ${input.channels}::text[], email_to = ${input.emailTo}, updated_at = ${deps.clock.now()}
        where owner_id = ${ownerOf(tx)}::uuid`.execute(sqlFor(tx));
      return get(tx);
    },

    async serverChannels(tx) {
      const { rows } = await sql<{ notify_channels: DeliveryChannelId[]; seen_at: Date }>`
        select notify_channels, seen_at from public.worker_status where id = 'worker'`.execute(sqlFor(tx));
      const row = rows[0];
      return {
        webpush: row?.notify_channels.includes('webpush') ?? false,
        email: row?.notify_channels.includes('email') ?? false,
        workerSeenAt: row?.seen_at.toISOString() ?? null,
        workerStale: row !== undefined && deps.clock.now().getTime() - row.seen_at.getTime() > WORKER_STALE_MS,
      };
    },
  };
}

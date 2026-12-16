import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { NotFoundError } from '@archlin/kernel';
import type { Clock, Ids, ReadTx, WriteTx } from '@archlin/kernel';
import { sql } from 'kysely';
import type { PushDeviceView, PushSubscribeInput } from '../../contracts';
import { truncateUserAgent } from '../auth/sessions';

export interface PushSubscriptionService {
  list(tx: ReadTx): Promise<PushDeviceView[]>;
  subscribe(tx: WriteTx, input: PushSubscribeInput, userAgent: string | null): Promise<PushDeviceView>;
  unsubscribe(tx: WriteTx, input: { endpoint: string }): Promise<void>;
  remove(tx: WriteTx, input: { deviceId: string }): Promise<void>;
}

interface DeviceRow {
  id: string;
  user_agent: string | null;
  created_at: Date;
  last_success_at: Date | null;
  endpoint_hash: string;
}

const view = (row: DeviceRow): PushDeviceView => ({
  id: row.id,
  userAgent: row.user_agent,
  createdAt: row.created_at.toISOString(),
  lastSuccessAt: row.last_success_at?.toISOString() ?? null,
  endpointHash: row.endpoint_hash,
});

// Hashed in SQL so no endpoint goes back to a screen.
const DEVICE_COLUMNS = sql`id, user_agent, created_at, last_success_at,
  encode(sha256(convert_to(endpoint, 'UTF8')), 'hex') as endpoint_hash`;

export function createPushSubscriptionService(deps: { clock: Clock; ids: Ids }): PushSubscriptionService {
  return {
    async list(tx) {
      const { rows } = await sql<DeviceRow>`
        select ${DEVICE_COLUMNS} from public.push_subscriptions
        order by created_at, id`.execute(sqlFor(tx));
      return rows.map(view);
    },

    async subscribe(tx, input, userAgent) {
      // A browser that subscribes again keeps its id, so deliveries already queued still find it.
      const { rows } = await sql<DeviceRow>`
        insert into public.push_subscriptions (id, owner_id, endpoint, p256dh, auth, user_agent, created_at)
        values (${deps.ids.uuidv7()}, ${ownerOf(tx)}, ${input.endpoint}, ${input.p256dh}, ${input.auth},
                ${truncateUserAgent(userAgent)}, ${deps.clock.now()})
        on conflict (owner_id, endpoint) do update
        set p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent
        returning ${DEVICE_COLUMNS}`.execute(sqlFor(tx));
      const row = rows[0];
      if (!row) throw new Error('The push subscription was not stored');
      return view(row);
    },

    async unsubscribe(tx, input) {
      await sql`delete from public.push_subscriptions where endpoint = ${input.endpoint}`.execute(sqlFor(tx));
    },

    async remove(tx, input) {
      const { rows } = await sql`
        delete from public.push_subscriptions where id = ${input.deviceId} returning id`.execute(sqlFor(tx));
      if (rows.length === 0) throw new NotFoundError('push_device_not_found', 'Perangkat tidak ditemukan');
    },
  };
}

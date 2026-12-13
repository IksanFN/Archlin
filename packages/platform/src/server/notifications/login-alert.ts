import { ownerOf, sqlFor } from '@archlin/db/scoped';
import type { Clock, Ids, WriteTx } from '@archlin/kernel';
import { sql } from 'kysely';
import { describeUserAgent, localTime } from '../../contracts';
import { truncateUserAgent } from '../auth/sessions';
import { loginBody, NOTIFICATION_COPY, NOTIFICATION_TTL_SECONDS } from './copy';
import { createIntent } from './intents';

// Called in the login's own transaction, after its security event: a browser never seen before raises one alert.
export async function queueLoginAlert(
  tx: WriteTx,
  deps: { ids: Ids; clock: Clock },
  input: { sessionPublicId: string; userAgent: string | null; now: Date },
): Promise<boolean> {
  const db = sqlFor(tx);
  const known = await sql`
    select 1 from public.security_events
    where event = 'login.success' and session_public_id is distinct from ${input.sessionPublicId}::uuid
      and user_agent is not distinct from ${truncateUserAgent(input.userAgent)}
    limit 1`.execute(db);
  if (known.rows.length > 0) return false;

  const { rows } = await sql<{ timezone: string }>`
    select timezone from public.user_settings where owner_id = ${ownerOf(tx)}::uuid`.execute(db);
  const settings = rows[0];
  if (!settings) throw new Error('The owner has no settings row');
  const { created } = await createIntent(
    tx,
    {
      itemKey: `login:${input.sessionPublicId}`,
      kind: 'login',
      title: NOTIFICATION_COPY.loginTitle,
      body: loginBody(describeUserAgent(input.userAgent), localTime(input.now, settings.timezone)),
      url: '/settings/security',
      ttlSeconds: NOTIFICATION_TTL_SECONDS.login,
      deliverAfter: input.now,
      channels: ['webpush'],
    },
    deps,
  );
  return created;
}

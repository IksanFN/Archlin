import { ownerOf, sqlFor } from '@archlin/db/scoped';
import type { Clock, ReadTx, ResurfaceContext } from '@archlin/kernel';
import { sql } from 'kysely';
import { localDate } from '../../contracts';
import { DEFAULT_TIMEZONE } from '../search/filters';

// Every "today" in resurfacing is the owner's calendar day.
export async function ownerContext(tx: ReadTx, clock: Clock): Promise<ResurfaceContext> {
  const ownerId = ownerOf(tx);
  const { rows } = await sql<{ timezone: string }>`
    select timezone from public.user_settings where owner_id = ${ownerId}::uuid`.execute(sqlFor(tx));
  const timezone = rows[0]?.timezone ?? DEFAULT_TIMEZONE;
  const now = clock.now();
  return { now, today: localDate(now, timezone), timezone, ownerId };
}

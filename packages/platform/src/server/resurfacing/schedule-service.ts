import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { ConflictError, NotFoundError, ValidationError } from '@archlin/kernel';
import type { Clock, Ids, ReadTx, WriteTx } from '@archlin/kernel';
import { sql } from 'kysely';
import { addDays, normalizeTime, REMINDER_MAX_DAYS_AHEAD } from '../../contracts';
import type { FieldReminderPlan, ScheduleMode, ScheduleView, SetReminderInput } from '../../contracts';
import { ownerContext } from './owner-context';
import type { ResurfacingDatabase, ReviewSchedulesTable } from './schema';

export interface ReviewScheduleService {
  // Without rediscover mutes: the manual schedule first, then field schedules by key.
  forEntity(tx: ReadTx, entityId: string): Promise<ScheduleView[]>;
  setReminder(tx: WriteTx, input: SetReminderInput): Promise<ScheduleView[]>;
  applyTypeDefault(tx: WriteTx, entityId: string, mode: 'none' | 'daily' | 'spaced'): Promise<void>;
  applyFieldReminders(tx: WriteTx, entityId: string, plan: FieldReminderPlan): Promise<void>;
}

interface NewSchedule {
  entityId: string;
  origin: ReviewSchedulesTable['origin'];
  mode: ScheduleMode;
  dueOn: string;
  remindAt: string | null;
}

const fieldOrigin = (key: string): `field:${string}` => `field:${key}`;

function dbOf(tx: ReadTx) {
  return sqlFor<ResurfacingDatabase>(tx);
}

export function createReviewScheduleService(deps: { clock: Clock; ids: Ids }): ReviewScheduleService {
  const { clock, ids } = deps;

  function insertSql(tx: WriteTx, row: NewSchedule) {
    const now = clock.now();
    return sql`
      insert into public.review_schedules as s
        (id, owner_id, entity_id, origin, mode, due_on, remind_at_time, created_at, updated_at)
      values (${ids.uuidv7()}, ${ownerOf(tx)}, ${row.entityId}, ${row.origin}, ${row.mode}, ${row.dueOn},
              ${row.remindAt}::time, ${now}, ${now})`;
  }

  // Item keys carry the id, so any change gets a new one: an action or send recorded for the old state must not
  // count for the new. An identical save writes nothing.
  async function arm(tx: WriteTx, row: NewSchedule): Promise<void> {
    await sql`
      ${insertSql(tx, row)}
      on conflict (owner_id, entity_id, origin) do update
      set id = excluded.id, mode = excluded.mode, step = 0, due_on = excluded.due_on,
          remind_at_time = excluded.remind_at_time, acknowledged_on = null, last_reviewed_at = null,
          notify = true, status = 'active', updated_at = excluded.updated_at
      where (s.mode, s.step, s.due_on, s.remind_at_time, s.acknowledged_on, s.last_reviewed_at, s.status)
        is distinct from (excluded.mode, 0, excluded.due_on, excluded.remind_at_time, null::date,
          null::timestamptz, 'active')`.execute(dbOf(tx));
  }

  async function insertIfMissing(tx: WriteTx, row: NewSchedule): Promise<void> {
    await sql`${insertSql(tx, row)} on conflict (owner_id, entity_id, origin) do nothing`.execute(dbOf(tx));
  }

  async function requireLiveEntity(tx: ReadTx, entityId: string): Promise<void> {
    const { rows } = await sql<{ deleted_at: Date | null }>`
      select deleted_at from public.entities where id = ${entityId}`.execute(dbOf(tx));
    const row = rows[0];
    if (!row) throw new NotFoundError('entity_not_found', 'Entitas tidak ditemukan');
    if (row.deleted_at !== null) throw new ConflictError('entity_in_trash', 'Entitas ada di sampah');
  }

  async function forEntity(tx: ReadTx, entityId: string): Promise<ScheduleView[]> {
    const { rows } = await sql<{
      id: string;
      origin: string;
      mode: ScheduleMode;
      step: number;
      due_on: string;
      remind_at_time: string | null;
      acknowledged_on: string | null;
      last_reviewed_at: Date | null;
      status: 'active' | 'done';
    }>`
      select id, origin, mode, step, due_on::text as due_on, remind_at_time::text as remind_at_time,
             acknowledged_on::text as acknowledged_on, last_reviewed_at, status
      from public.review_schedules
      where entity_id = ${entityId} and origin <> 'rediscover_mute'
      order by origin <> 'manual', origin collate "C"`.execute(dbOf(tx));
    return rows.map((row) => ({
      id: row.id,
      origin: row.origin,
      mode: row.mode,
      step: row.step,
      dueOn: row.due_on,
      remindAt: row.remind_at_time === null ? null : normalizeTime(row.remind_at_time),
      acknowledgedOn: row.acknowledged_on,
      lastReviewedAt: row.last_reviewed_at?.toISOString() ?? null,
      status: row.status,
    }));
  }

  // A daily pin is due at once; the first spaced review waits one day.
  const firstDue = (mode: 'daily' | 'spaced', today: string): string => (mode === 'daily' ? today : addDays(today, 1));

  return {
    forEntity,

    async setReminder(tx, input) {
      const { entityId } = input;
      await requireLiveEntity(tx, entityId);
      if (input.choice === 'none') {
        await sql`delete from public.review_schedules where entity_id = ${entityId} and origin = 'manual'`.execute(
          dbOf(tx),
        );
        return forEntity(tx, entityId);
      }
      const { today } = await ownerContext(tx, clock);
      let dueOn: string;
      let remindAt: string | null = null;
      if (input.choice === 'once') {
        if (input.date < today) throw new ValidationError('reminder_date_past', 'Tanggal sudah lewat');
        if (input.date > addDays(today, REMINDER_MAX_DAYS_AHEAD)) {
          throw new ValidationError('reminder_date_too_far', 'Tanggal terlalu jauh');
        }
        dueOn = input.date;
        remindAt = input.time;
      } else {
        dueOn = firstDue(input.choice, today);
      }
      await arm(tx, { entityId, origin: 'manual', mode: input.choice, dueOn, remindAt });
      return forEntity(tx, entityId);
    },

    async applyTypeDefault(tx, entityId, mode) {
      if (mode === 'none') return;
      const { today } = await ownerContext(tx, clock);
      await insertIfMissing(tx, { entityId, origin: 'manual', mode, dueOn: firstDue(mode, today), remindAt: null });
    },

    async applyFieldReminders(tx, entityId, plan) {
      if (plan.keepOnly !== null) {
        const kept = plan.keepOnly.map(fieldOrigin);
        await sql`delete from public.review_schedules
                  where entity_id = ${entityId} and origin like 'field:%' and origin <> all(${kept}::text[])`.execute(
          dbOf(tx),
        );
      }
      if (plan.remove.length > 0) {
        const removed = plan.remove.map(fieldOrigin);
        await sql`delete from public.review_schedules
                  where entity_id = ${entityId} and origin = any(${removed}::text[])`.execute(dbOf(tx));
      }
      const row = ({ key, dueOn }: { key: string; dueOn: string }): NewSchedule => ({
        entityId,
        origin: fieldOrigin(key),
        mode: 'once',
        dueOn,
        remindAt: null,
      });
      for (const reminder of plan.set) await arm(tx, row(reminder));
      for (const reminder of plan.ensure) await insertIfMissing(tx, row(reminder));
    },
  };
}

import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { ConflictError, NotFoundError, ValidationError } from '@archlin/kernel';
import type { Clock, Ids, ReadTx, RelatedSeverity, WriteTx } from '@archlin/kernel';
import { sql } from 'kysely';
import { CONTEXT_TRIGGERS_PER_ENTITY_MAX } from '../../contracts';
import type { AddTriggerInput, ContextTriggerView, TriggerType } from '../../contracts';
import type { ContextDatabase } from './schema';

export interface TriggerService {
  forEntity(tx: ReadTx, entityId: string): Promise<ContextTriggerView[]>;
  add(tx: WriteTx, input: AddTriggerInput): Promise<ContextTriggerView>;
  remove(tx: WriteTx, input: { triggerId: string }): Promise<void>;
}

interface TriggerRow {
  id: string;
  trigger_type: TriggerType;
  trigger_value: string;
  value_label: string | null;
  severity: RelatedSeverity;
  message: string | null;
  created_at: Date;
}

function dbOf(tx: ReadTx) {
  return sqlFor<ContextDatabase>(tx);
}

function toView(row: TriggerRow): ContextTriggerView {
  return {
    id: row.id,
    type: row.trigger_type,
    value: row.trigger_value,
    valueLabel: row.value_label,
    severity: row.severity,
    message: row.message,
    createdAt: row.created_at.toISOString(),
  };
}

export function createTriggerService(deps: { clock: Clock; ids: Ids }): TriggerService {
  const { clock, ids } = deps;

  // The CASE keeps the uuid cast away from keyword rows, whose value is plain text.
  async function views(tx: ReadTx, where: { entityId: string } | { id: string }): Promise<ContextTriggerView[]> {
    const filter = 'id' in where ? sql`t.id = ${where.id}` : sql`t.entity_id = ${where.entityId}`;
    const { rows } = await sql<TriggerRow>`
      select t.id, t.trigger_type, t.trigger_value, t.severity, t.message, t.created_at,
             case t.trigger_type
               when 'tag' then (select g.name from public.tags g where g.id = t.trigger_value::uuid)
               when 'space' then (select s.name from public.spaces s where s.id = t.trigger_value::uuid)
               when 'entity' then (select e.title from public.entities e
                                   where e.id = t.trigger_value::uuid and e.deleted_at is null)
             end as value_label
      from public.context_triggers t
      where ${filter}
      order by t.created_at, t.id`.execute(dbOf(tx));
    return rows.map(toView);
  }

  // The row lock makes two adds for one page take turns, so both cannot pass the limit.
  async function lockLiveEntity(tx: WriteTx, entityId: string): Promise<void> {
    const { rows } = await sql<{ deleted_at: Date | null }>`
      select deleted_at from public.entities where id = ${entityId} for no key update`.execute(dbOf(tx));
    const row = rows[0];
    if (!row) throw new NotFoundError('entity_not_found', 'Entitas tidak ditemukan');
    if (row.deleted_at !== null) throw new ConflictError('entity_in_trash', 'Entitas ada di sampah');
  }

  async function requireTarget(tx: ReadTx, type: Exclude<TriggerType, 'keyword'>, id: string): Promise<void> {
    const target = {
      entity: sql`select 1 from public.entities where id = ${id} and deleted_at is null`,
      tag: sql`select 1 from public.tags where id = ${id}`,
      space: sql`select 1 from public.spaces where id = ${id}`,
    }[type];
    const { rows } = await target.execute(dbOf(tx));
    if (rows.length === 0) throw new ValidationError('trigger_target_not_found', 'Target aturan tidak ditemukan');
  }

  return {
    forEntity: (tx, entityId) => views(tx, { entityId }),

    async add(tx, input) {
      const { type, severity, message } = input;
      // Stored ids are lowercase, whatever case a client sends.
      const entityId = input.entityId.toLowerCase();
      const value = type === 'keyword' ? input.value : input.value.toLowerCase();
      await lockLiveEntity(tx, entityId);
      if (type === 'entity' && value === entityId) {
        throw new ValidationError('trigger_self', 'Halaman tidak bisa menjadi pemicu dirinya sendiri');
      }
      if (type !== 'keyword') await requireTarget(tx, type, value);

      const { rows: counted } = await sql<{ total: number }>`
        select count(*)::int as total from public.context_triggers where entity_id = ${entityId}`.execute(dbOf(tx));
      if ((counted[0]?.total ?? 0) >= CONTEXT_TRIGGERS_PER_ENTITY_MAX) {
        throw new ValidationError('too_many_triggers', 'Aturan untuk halaman ini sudah penuh');
      }

      const id = ids.uuidv7();
      const { rows: inserted } = await sql`
        insert into public.context_triggers
          (id, owner_id, entity_id, trigger_type, trigger_value, severity, message, created_at)
        values (${id}, ${ownerOf(tx)}, ${entityId}, ${type}, ${value}, ${severity}, ${message}, ${clock.now()})
        on conflict on constraint context_triggers_rule_uk do nothing
        returning id`.execute(dbOf(tx));
      const [view] = inserted.length > 0 ? await views(tx, { id }) : [];
      if (!view) throw new ConflictError('trigger_exists', 'Aturan yang sama sudah ada');
      return view;
    },

    async remove(tx, { triggerId }) {
      const { rows } = await sql`delete from public.context_triggers where id = ${triggerId} returning id`.execute(
        dbOf(tx),
      );
      if (rows.length === 0) throw new NotFoundError('trigger_not_found', 'Aturan tidak ditemukan');
    },
  };
}

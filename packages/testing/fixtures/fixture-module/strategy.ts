import { sqlFor } from '@archlin/db/scoped';
import { defineResurfacingStrategy, ValidationError } from '@archlin/kernel';
import type { BriefingSectionDefinition, ResurfacingStrategy } from '@archlin/kernel';
import { sql } from 'kysely';

export const fixtureDueSection: BriefingSectionDefinition = {
  id: 'fixture.due',
  label: 'Jatuh tempo fixture',
  icon: 'cube',
  order: 15,
};

// A module's own due list: it reaches the briefing through the registry alone (spec 16, criterion S5).
export const fixtureDueStrategy: ResurfacingStrategy = defineResurfacingStrategy({
  id: 'fixture.due',
  sections: [fixtureDueSection.id],
  async collect(ctx, tx) {
    const { rows } = await sql<{ entity_id: string; kind: string }>`
      select d.entity_id, e.kind
      from public.fixture_item_due d
      join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id and e.deleted_at is null
      where not d.done and d.due_on <= ${ctx.today}
      order by d.entity_id`.execute(sqlFor(tx));
    return rows.map((row) => ({
      key: `fixtureDue:${row.entity_id}:${ctx.today}`,
      strategyId: 'fixture.due',
      entity: { id: row.entity_id, kind: row.kind },
      section: fixtureDueSection.id,
      reason: 'Jatuh tempo fixture',
      priority: 0,
      actions: [{ id: 'done', label: 'Selesai' }],
      notify: 'digest',
    }));
  },
  async act(item, actionId, _ctx, tx) {
    if (actionId !== 'done') throw new ValidationError('unknown_action', 'Aksi tidak dikenali');
    await sql`update public.fixture_item_due set done = true where entity_id = ${item.entity?.id ?? null}`.execute(
      sqlFor(tx),
    );
  },
});

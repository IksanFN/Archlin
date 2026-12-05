import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { defineCaptureTarget } from '@archlin/kernel';
import type { CaptureTarget } from '@archlin/kernel';
import type { CaptureModuleDeps } from '@archlin/platform/server';
import { sql } from 'kysely';
import { z } from 'zod';

export const fixtureNoteInputSchema = z.strictObject({ spaceId: z.uuid(), title: z.string().trim().min(1).max(200) });

// Writes an item and its text. The title 'fail-commit' makes it throw after both writes, so tests can see them undone.
export function createFixtureCaptureTargets(deps: Pick<CaptureModuleDeps, 'tree'>): CaptureTarget[] {
  return [
    defineCaptureTarget({
      id: 'fixture.note',
      label: 'Catatan fixture',
      icon: 'cube',
      inputSchema: fixtureNoteInputSchema,
      async commit(item, input, tx) {
        const entity = await deps.tree.create(tx, {
          kind: 'fixture.item',
          spaceId: input.spaceId,
          parentId: null,
          title: input.title,
          icon: null,
          placement: 'last',
        });
        await sql`insert into public.fixture_item_texts (owner_id, entity_id, body)
                  values (${ownerOf(tx)}, ${entity.id}, ${item.rawText})`.execute(sqlFor(tx));
        if (input.title === 'fail-commit') throw new Error('fixture commit failure');
        return { entityId: entity.id };
      },
    }),
  ];
}

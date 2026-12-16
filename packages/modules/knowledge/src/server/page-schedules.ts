import { sqlFor } from '@archlin/db/scoped';
import type { WriteTx } from '@archlin/kernel';
import type { ReviewScheduleService } from '@archlin/platform/server';
import { parseFieldSchema } from '../shared/field-schema';
import { planFieldReminders } from './field-reminders';
import type { KnowledgeDatabase } from './schema';

// The one place a page write turns into review schedules, so every write path keeps the same rules.
export async function syncPageSchedules(
  tx: WriteTx,
  schedules: ReviewScheduleService,
  input: {
    entityId: string;
    noteTypeId: string;
    before: Readonly<Record<string, unknown>>;
    after: Readonly<Record<string, unknown>>;
    typeChanged: boolean;
    applyDefault: boolean;
  },
): Promise<void> {
  const type = await sqlFor<KnowledgeDatabase>(tx)
    .selectFrom('kb_note_types')
    .select(['field_schema', 'default_review_mode'])
    .where('id', '=', input.noteTypeId)
    .executeTakeFirstOrThrow();
  const plan = planFieldReminders({
    fields: parseFieldSchema(type.field_schema),
    before: input.before,
    after: input.after,
    typeChanged: input.typeChanged,
  });
  await schedules.applyFieldReminders(tx, input.entityId, plan);
  if (input.applyDefault) await schedules.applyTypeDefault(tx, input.entityId, type.default_review_mode);
}

import { addDays } from '@archlin/platform/contracts';
import type { FieldReminderPlan } from '@archlin/platform/contracts';
import { isCalendarDate } from '../shared/field-schema';
import type { FieldDefinition } from '../shared/field-schema';

// A stored value that is no real date counts as empty, so legacy data cannot schedule anything.
function dateAt(properties: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = Object.hasOwn(properties, key) ? properties[key] : undefined;
  return typeof value === 'string' && isCalendarDate(value) ? value : null;
}

// An autosave that keeps a date plans nothing, so a reminder marked done stays done.
export function planFieldReminders(input: {
  fields: readonly FieldDefinition[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
  typeChanged: boolean;
}): FieldReminderPlan {
  const set: { key: string; dueOn: string }[] = [];
  const ensure: { key: string; dueOn: string }[] = [];
  const remove: string[] = [];
  const keys: string[] = [];
  for (const field of input.fields) {
    if (field.type !== 'date' || field.remind === undefined) continue;
    keys.push(field.key);
    const before = dateAt(input.before, field.key);
    const after = dateAt(input.after, field.key);
    if (after === null) {
      if (before !== null || input.typeChanged) remove.push(field.key);
      continue;
    }
    const reminder = { key: field.key, dueOn: addDays(after, -field.remind.daysBefore) };
    if (after !== before) set.push(reminder);
    else if (input.typeChanged) ensure.push(reminder);
  }
  return { set, ensure, remove, keepOnly: input.typeChanged ? keys : null };
}

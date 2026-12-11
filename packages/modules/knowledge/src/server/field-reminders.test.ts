import { describe, expect, it } from 'vitest';
import type { FieldDefinition } from '../shared/field-schema';
import { planFieldReminders } from './field-reminders';

const validUntil: FieldDefinition = { key: 'valid_until', label: 'Berlaku sampai', type: 'date', remind: { daysBefore: 7 } };
const plain: FieldDefinition = { key: 'date', label: 'Tanggal', type: 'date' };
const nothing = { set: [], ensure: [], remove: [], keepOnly: null };

const plan = (before: Record<string, unknown>, after: Record<string, unknown>, typeChanged = false) =>
  planFieldReminders({ fields: [validUntil], before, after, typeChanged });

describe('planFieldReminders', () => {
  it('plans nothing when no date field has remind', () => {
    expect(planFieldReminders({ fields: [plain], before: {}, after: { date: '2026-12-31' }, typeChanged: false }))
      .toEqual(nothing);
  });

  it('a new date sets a reminder daysBefore earlier', () => {
    expect(plan({}, { valid_until: '2026-12-31' }).set).toEqual([{ key: 'valid_until', dueOn: '2026-12-24' }]);
  });

  it('an unchanged date plans nothing', () => {
    expect(plan({ valid_until: '2026-12-31' }, { valid_until: '2026-12-31' })).toEqual(nothing);
  });

  it('an emptied or impossible date removes its reminder', () => {
    expect(plan({ valid_until: '2026-12-31' }, { valid_until: '' }).remove).toEqual(['valid_until']);
    expect(plan({ valid_until: '2026-12-31' }, {}).remove).toEqual(['valid_until']);
    expect(plan({ valid_until: '2026-12-31' }, { valid_until: '2026-02-31' })).toEqual({
      ...nothing,
      remove: ['valid_until'],
    });
  });

  it('an empty date that stays empty plans nothing', () => {
    expect(plan({ valid_until: '' }, { valid_until: null })).toEqual(nothing);
  });

  it('a type change ensures every remind field and keeps only those keys', () => {
    expect(plan({ valid_until: '2026-12-31' }, { valid_until: '2026-12-31' }, true)).toEqual({
      set: [],
      ensure: [{ key: 'valid_until', dueOn: '2026-12-24' }],
      remove: [],
      keepOnly: ['valid_until'],
    });
  });
});

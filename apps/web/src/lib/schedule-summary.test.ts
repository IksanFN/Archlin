import type { ScheduleView } from '@archlin/platform/contracts';
import { describe, expect, it } from 'vitest';
import { fieldReminderLines, manualChoice, scheduleMeta, timeZoneLabel } from './schedule-summary';

const schedule = (extra: Partial<ScheduleView>): ScheduleView => ({
  id: 's',
  origin: 'manual',
  mode: 'once',
  step: 0,
  dueOn: '2026-12-24',
  remindAt: null,
  acknowledgedOn: null,
  lastReviewedAt: null,
  status: 'active',
  ...extra,
});

const today = '2026-12-11';

describe('manual reminder', () => {
  it('names the manual choice and describes it for the title meta', () => {
    expect(scheduleMeta([schedule({ mode: 'spaced', dueOn: '2026-12-14' })], today)).toBe('Review berkala · berikutnya 14 Des');
    expect(scheduleMeta([schedule({ remindAt: '09:00' })], today)).toBe('Sekali pada 24 Des, 09.00');
    expect(scheduleMeta([schedule({})], today)).toBe('Sekali pada 24 Des');
    expect(scheduleMeta([schedule({ mode: 'daily', dueOn: today })], today)).toBe('Setiap hari');
    expect(manualChoice([schedule({ mode: 'spaced' })])).toBe('spaced');
    expect(manualChoice([])).toBe('none');
  });

  it('says today for a review that is already due and names the year when it is another one', () => {
    expect(scheduleMeta([schedule({ mode: 'spaced', dueOn: '2026-12-09' })], today)).toBe('Review berkala · berikutnya hari ini');
    expect(scheduleMeta([schedule({ dueOn: '2027-01-05' })], today)).toBe('Sekali pada 5 Jan 2027');
  });

  it('counts a finished reminder and a field reminder as no manual choice', () => {
    const rows = [schedule({ status: 'done' }), schedule({ origin: 'field:valid_until' })];

    expect(manualChoice(rows)).toBe('none');
    expect(scheduleMeta(rows, today)).toBeNull();
  });
});

describe('field reminders', () => {
  const labels = { valid_until: 'Berlaku sampai' };

  it('lists field reminders by the current field label only', () => {
    const rows = [
      schedule({ origin: 'field:valid_until' }),
      schedule({ origin: 'field:dropped_field' }),
      schedule({ origin: 'manual' }),
    ];

    expect(fieldReminderLines(rows, labels, today)).toEqual(['Berlaku sampai · diingatkan 24 Des']);
  });

  it('leaves out a field reminder that was already finished', () => {
    expect(fieldReminderLines([schedule({ origin: 'field:valid_until', status: 'done' })], labels, today)).toEqual([]);
  });
});

describe('timeZoneLabel', () => {
  it('adds the short zone name people know', () => {
    expect(timeZoneLabel('Asia/Jakarta', new Date('2026-12-11T00:00:00Z'))).toBe('Asia/Jakarta (WIB)');
  });
});

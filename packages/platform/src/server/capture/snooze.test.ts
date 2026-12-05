import { describe, expect, it } from 'vitest';
import { SNOOZE_LOCAL_TIME, snoozeDate } from './snooze';

// 2026-12-02 is a Wednesday, 2026-12-06 a Sunday, 2026-12-07 a Monday.
describe('snoozeDate', () => {
  it('wakes snoozed items at eight in the morning', () => expect(SNOOZE_LOCAL_TIME).toBe('08:00'));

  it('tomorrow is the next calendar day', () => {
    expect(snoozeDate('2026-12-31', { preset: 'tomorrow' })).toBe('2027-01-01');
    expect(snoozeDate('2028-02-28', { preset: 'tomorrow' })).toBe('2028-02-29');
  });

  it('next_monday is the first Monday after today', () => {
    expect(snoozeDate('2026-12-02', { preset: 'next_monday' })).toBe('2026-12-07');
    expect(snoozeDate('2026-12-06', { preset: 'next_monday' })).toBe('2026-12-07');
    expect(snoozeDate('2026-12-07', { preset: 'next_monday' })).toBe('2026-12-14');
  });

  it('a picked date must be after today', () => {
    expect(snoozeDate('2026-12-04', { date: '2026-12-05' })).toBe('2026-12-05');
    for (const date of ['2026-12-04', '2026-11-30']) {
      expect(() => snoozeDate('2026-12-04', { date })).toThrow(expect.objectContaining({ code: 'snooze_in_past' }));
    }
  });
});

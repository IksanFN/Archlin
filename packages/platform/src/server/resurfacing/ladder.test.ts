import { describe, expect, it } from 'vitest';
import { daysBetween } from '../../contracts';
import { nextStep, reviewDueOn } from './ladder';

describe('review ladder', () => {
  it('moves along the ladder by grade', () => {
    expect(nextStep(0, 'remember')).toBe(1);
    expect(nextStep(7, 'remember')).toBe(7);
    expect(nextStep(3, 'fuzzy')).toBe(3);
    expect(nextStep(5, 'forgot')).toBe(0);
  });

  it('schedules the next review from today', () => {
    expect(reviewDueOn('2026-12-11', 0)).toBe('2026-12-12');
    expect(reviewDueOn('2026-12-11', 7)).toBe('2027-06-09');
  });

  it('eight Ingat in a row climb to 180 days and stay there', () => {
    let step = 0;
    const offsets: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      step = nextStep(step, 'remember');
      offsets.push(daysBetween('2026-12-11', reviewDueOn('2026-12-11', step)));
    }
    expect(offsets).toEqual([3, 7, 14, 30, 60, 120, 180, 180]);
  });

  it('refuses a step the ladder does not have', () => {
    expect(() => reviewDueOn('2026-12-11', 8)).toThrow(RangeError);
    expect(() => reviewDueOn('2026-12-11', -1)).toThrow(RangeError);
  });
});

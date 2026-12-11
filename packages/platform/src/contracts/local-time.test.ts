import { describe, expect, it } from 'vitest';
import {
  addDays,
  daysBetween,
  isQuiet,
  isWeekend,
  localDate,
  localTime,
  normalizeTime,
  quietDeferral,
  zonedInstant,
} from './local-time';

const night = { start: '22:00', end: '07:00' };

describe('local date and time', () => {
  it('reads the owner date and time in their zone', () => {
    const at = new Date('2026-12-10T17:30:00Z');
    expect(localDate(at, 'Asia/Jakarta')).toBe('2026-12-11');
    expect(localTime(at, 'Asia/Jakarta')).toBe('00:30');
    expect(localDate(at, 'America/New_York')).toBe('2026-12-10');
    expect(localTime(new Date('2026-12-10T17:00:00Z'), 'Asia/Jakarta')).toBe('00:00');
  });

  it('adds days across months, years and a leap day', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-11', -11)).toBe('2026-11-30');
    expect(daysBetween('2026-12-01', '2026-12-11')).toBe(10);
    expect(daysBetween('2026-12-11', '2026-12-01')).toBe(-10);
  });

  it('knows the weekend', () => {
    expect(isWeekend('2026-12-11')).toBe(false);
    expect(isWeekend('2026-12-12')).toBe(true);
    expect(isWeekend('2026-12-13')).toBe(true);
    expect(isWeekend('2026-12-14')).toBe(false);
  });

  it('normalizes the time Postgres returns', () => {
    expect(normalizeTime('07:30:00')).toBe('07:30');
    expect(normalizeTime('07:30')).toBe('07:30');
  });
});

describe('wall time to instant', () => {
  it('turns a wall time into an instant', () => {
    expect(zonedInstant('2026-12-11', '07:30', 'Asia/Jakarta').toISOString()).toBe('2026-12-11T00:30:00.000Z');
    expect(zonedInstant('2026-12-11', '07:30', 'Asia/Kathmandu').toISOString()).toBe('2026-12-11T01:45:00.000Z');
    expect(zonedInstant('2026-12-11', '00:00', 'UTC').toISOString()).toBe('2026-12-11T00:00:00.000Z');
  });

  it('zonedInstant moves a time that does not exist to the first valid minute', () => {
    expect(zonedInstant('2026-03-08', '02:30', 'America/New_York').toISOString()).toBe('2026-03-08T07:00:00.000Z');
  });

  it('takes the earlier instant of a time that happens twice', () => {
    expect(zonedInstant('2026-11-01', '01:30', 'America/New_York').toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  it('finishes on a jump that is not a whole number of minutes', () => {
    expect(zonedInstant('1972-01-07', '00:00', 'Africa/Monrovia').toISOString()).toBe('1972-01-07T00:44:30.000Z');
  });

  it('handles a zone that skipped a whole day', () => {
    expect(zonedInstant('2011-12-30', '07:30', 'Pacific/Apia').toISOString()).toBe('2011-12-30T10:00:00.000Z');
  });
});

describe('quiet hours', () => {
  it('quiet hours that cross midnight cover 23:00 and 06:59 but not 07:00', () => {
    expect(isQuiet('23:00', night)).toBe(true);
    expect(isQuiet('22:00', night)).toBe(true);
    expect(isQuiet('06:59', night)).toBe(true);
    expect(isQuiet('07:00', night)).toBe(false);
    expect(isQuiet('21:59', night)).toBe(false);
    expect(isQuiet('14:00', { start: '13:00', end: '15:00' })).toBe(true);
    expect(isQuiet('15:00', { start: '13:00', end: '15:00' })).toBe(false);
    expect(isQuiet('03:00', { start: '07:00', end: '07:00' })).toBe(false);
  });

  it('defers a send inside quiet hours to the next quiet end', () => {
    expect(quietDeferral(new Date('2026-12-11T16:00:00Z'), 'Asia/Jakarta', night).toISOString()).toBe(
      '2026-12-12T00:00:00.000Z',
    );
    expect(quietDeferral(new Date('2026-12-10T23:00:00Z'), 'Asia/Jakarta', night).toISOString()).toBe(
      '2026-12-11T00:00:00.000Z',
    );
    const day = new Date('2026-12-11T05:00:00Z');
    expect(quietDeferral(day, 'Asia/Jakarta', night)).toEqual(day);
  });

  it('never defers into the past when the quiet end happens twice', () => {
    const quiet = { start: '00:00', end: '01:45' };
    // 01:30 for the second time, after the clocks went back.
    expect(quietDeferral(new Date('2026-11-01T06:30:00Z'), 'America/New_York', quiet).toISOString()).toBe(
      '2026-11-01T06:45:00.000Z',
    );
  });
});

import { describe, expect, it } from 'vitest';
import {
  ageLabel,
  dayAfter,
  firstMessageMeta,
  formatSentDateTime,
  formatSentTime,
  isAging,
  messageBody,
  purgeCountdownDays,
  snoozedUntilLabel,
} from './inbox-time';

const whatsapp = (messages: { sender: string; sentAt: string | null; text: string }[]) => ({ format: 'whatsapp' as const, messages });

describe('copied chat messages', () => {
  it('reads sender and time from the first WhatsApp message only', () => {
    expect(
      firstMessageMeta(
        whatsapp([
          { sender: 'Rudi', sentAt: '2026-12-04T14:05', text: 'x' },
          { sender: 'Sari', sentAt: '2026-12-04T14:06', text: 'y' },
        ]),
      ),
    ).toEqual({ sender: 'Rudi', sentAt: '2026-12-04T14:05' });
    expect(firstMessageMeta({ format: 'plain' })).toBeNull();
    expect(firstMessageMeta(whatsapp([]))).toBeNull();
  });

  it('shows one message without its prefix and several messages as copied', () => {
    const raw = '[04/12/26 14.05] Rudi: Pindah VPN';
    expect(messageBody(raw, whatsapp([{ sender: 'Rudi', sentAt: null, text: 'Pindah VPN' }]))).toBe('Pindah VPN');
    const two = `${raw}\n[04/12/26 14.06] Sari: Oke`;
    expect(
      messageBody(two, whatsapp([
        { sender: 'Rudi', sentAt: null, text: 'Pindah VPN' },
        { sender: 'Sari', sentAt: null, text: 'Oke' },
      ])),
    ).toBe(two);
    expect(messageBody('biasa', { format: 'plain' })).toBe('biasa');
  });

  it('prints the phone time as written, without moving it between zones', () => {
    expect(formatSentTime('2026-12-04T14:05')).toBe('14.05');
    expect(formatSentDateTime('2026-11-02T21:14')).toBe('2/11/26 21.14');
  });
});

// Friday 4 December 2026, noon in Jakarta.
const now = new Date('2026-12-04T05:00:00Z');

describe('inbox times', () => {
  it('labels age and flags items older than seven days', () => {
    expect(ageLabel('2026-12-04T04:59:30Z', now)).toBe('baru saja');
    expect(ageLabel('2026-12-04T04:55:00Z', now)).toBe('5 menit');
    expect(ageLabel('2026-12-04T02:00:00Z', now)).toBe('3 jam');
    expect(ageLabel('2026-11-26T05:00:00Z', now)).toBe('8 hari');
    expect(ageLabel('2026-12-04T05:10:00Z', now)).toBe('baru saja');
    expect(isAging('2026-11-27T05:01:00Z', now)).toBe(false);
    expect(isAging('2026-11-27T04:59:00Z', now)).toBe(true);
  });

  it('counts down the thirty-day purge without going below zero', () => {
    expect(purgeCountdownDays('2026-11-27T05:00:00Z', now)).toBe(23);
    expect(purgeCountdownDays('2026-11-04T06:00:00Z', now)).toBe(0);
    expect(purgeCountdownDays('2026-10-01T00:00:00Z', now)).toBe(0);
  });

  // The label always follows "Muncul lagi", so a relative day is written in lower case and a weekday keeps its capital.
  it('names the snooze time relative to today in the owner zone', () => {
    expect(snoozedUntilLabel('2026-12-05T01:00:00Z', now, 'Asia/Jakarta')).toBe('besok, 08.00');
    expect(snoozedUntilLabel('2026-12-07T01:00:00Z', now, 'Asia/Jakarta')).toBe('Senin, 08.00');
    expect(snoozedUntilLabel('2026-12-12T01:00:00Z', now, 'Asia/Jakarta')).toBe('12 Des, 08.00');
    expect(snoozedUntilLabel('2027-01-11T01:00:00Z', now, 'Asia/Jakarta')).toBe('11 Jan 2027, 08.00');
    // 17:30 UTC on Friday is already Saturday in Jakarta.
    expect(snoozedUntilLabel('2026-12-05T01:00:00Z', new Date('2026-12-04T17:30:00Z'), 'Asia/Jakarta')).toBe('hari ini, 08.00');
  });

  it('offers the day after today in the owner zone as the earliest snooze date', () => {
    expect(dayAfter(now, 'Asia/Jakarta')).toBe('2026-12-05');
    expect(dayAfter(new Date('2026-12-31T17:30:00Z'), 'Asia/Jakarta')).toBe('2027-01-02');
  });
});

import { describe, expect, it } from 'vitest';
import { ACTION_LABELS, DAILY_REASON, inboxReason, onceReason, rediscoverReason, spacedReason } from './copy';
import { PLATFORM_SECTIONS } from './sections';

const today = '2026-12-11';

describe('resurfacing copy', () => {
  it('writes the reasons the briefing shows', () => {
    expect(onceReason({ today, dueOn: today, remindAt: null })).toBe('Pengingat hari ini');
    expect(onceReason({ today, dueOn: today, remindAt: '14:00' })).toBe('Pengingat pukul 14.00');
    expect(onceReason({ today, dueOn: '2026-12-09', remindAt: '14:00' })).toBe('Terlambat 2 hari');
    expect(spacedReason({ step: 2, today, lastReviewedOn: '2026-12-04' })).toBe('Review ke-3 · terakhir 7 hari lalu');
    expect(spacedReason({ step: 0, today, lastReviewedOn: null })).toBe('Review pertama');
    expect(inboxReason({ open: 6, aged: 0 })).toBe('6 item belum dirapikan');
    expect(inboxReason({ open: 6, aged: 2 })).toBe('6 item belum dirapikan · 2 lebih dari 7 hari');
    expect(rediscoverReason({ starred: true, scheduled: true, backlinks: 4, idleDays: 64 })).toBe(
      'Berbintang · terakhir dilihat 64 hari lalu',
    );
    expect(rediscoverReason({ starred: false, scheduled: true, backlinks: 4, idleDays: 61 })).toBe(
      'Punya jadwal review · terakhir dilihat 61 hari lalu',
    );
    expect(rediscoverReason({ starred: false, scheduled: false, backlinks: 4, idleDays: null })).toBe(
      'Ditautkan dari 4 halaman · belum pernah dibuka',
    );
  });

  it('never contains an em dash', () => {
    const copy = [
      ...Object.values(ACTION_LABELS),
      DAILY_REASON,
      ...PLATFORM_SECTIONS.flatMap((section) => [section.label, section.digestLabel ?? '']),
      onceReason({ today, dueOn: today, remindAt: '14:00' }),
      spacedReason({ step: 2, today, lastReviewedOn: '2026-12-04' }),
      inboxReason({ open: 6, aged: 2 }),
      rediscoverReason({ starred: false, scheduled: false, backlinks: 4, idleDays: null }),
    ];
    expect(copy.filter((text) => text.includes('—'))).toEqual([]);
  });
});

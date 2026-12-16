import { describe, expect, it } from 'vitest';
import { setReminderInputSchema } from './resurfacing';

describe('reminder input', () => {
  it('refuses a past or impossible date for Sekali pada', () => {
    const base = { entityId: crypto.randomUUID(), choice: 'once' as const };
    expect(setReminderInputSchema.safeParse({ ...base, date: '2026-02-31', time: null }).success).toBe(false);
    expect(setReminderInputSchema.safeParse({ ...base, date: '2026-12-24', time: '24:00' }).success).toBe(false);
    expect(setReminderInputSchema.safeParse({ ...base, date: '2026-12-24', time: '09:00' }).success).toBe(true);
    expect(setReminderInputSchema.safeParse({ ...base, choice: 'daily', date: '2026-12-24' }).success).toBe(false);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeadlineError, withDeadline } from './deadline';

describe('withDeadline', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects after the deadline and resolves before it', async () => {
    vi.useFakeTimers();
    const late = withDeadline(new Promise(() => undefined), 300);
    vi.advanceTimersByTime(300);
    await expect(late).rejects.toMatchObject({ code: 'deadline' });
    await expect(withDeadline(Promise.resolve(1), 300)).resolves.toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('propagates a rejection that occurs before the deadline and clears its timer', async () => {
    vi.useFakeTimers();
    const boom = new Error('boom');
    await expect(withDeadline(Promise.reject(boom), 300)).rejects.toBe(boom);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('absorbs a late rejection after the deadline without an unhandled rejection', async () => {
    vi.useFakeTimers();
    let rejectWork: ((reason?: unknown) => void) | undefined;
    const work = new Promise<number>((_resolve, reject) => {
      rejectWork = reject;
    });
    const raced = withDeadline(work, 100);
    vi.advanceTimersByTime(100);
    await expect(raced).rejects.toBeInstanceOf(DeadlineError);
    rejectWork?.(new Error('too late'));
    await Promise.resolve();
  });
});

import { describe, expect, it } from 'vitest';
import { createSearchSession } from './search-session';

describe('createSearchSession', () => {
  it('accepts only the newest request', () => {
    const s = createSearchSession<string>();
    const first = s.next();
    const second = s.next();
    expect(s.accept(second, 'b')).toBe(true);
    expect(s.accept(first, 'a')).toBe(false);
  });

  it('rejects an older answer that arrives before the newest one', () => {
    const s = createSearchSession<string>();
    const first = s.next();
    const second = s.next();
    const third = s.next();
    expect(s.accept(second, 'b')).toBe(false);
    expect(s.accept(first, 'a')).toBe(false);
    expect(s.accept(third, 'c')).toBe(true);
  });

  it('keeps accepting the newest sequence and reports it as latest', () => {
    const s = createSearchSession<string>();
    expect(s.latest()).toBe(0);
    const seq = s.next();
    expect(s.latest()).toBe(seq);
    expect(s.accept(seq, 'a')).toBe(true);
    expect(s.accept(seq, 'a')).toBe(true);
  });

  it('never accepts a sequence before any request was made', () => {
    expect(createSearchSession<string>().accept(0, 'a')).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { exceedsCodePoints, firstCodePoints } from './text';

describe('code point bounds', () => {
  it('counts an astral character as one, as Postgres char_length does', () => {
    expect(exceedsCodePoints('😀'.repeat(3), 3)).toBe(false);
    expect(exceedsCodePoints('😀'.repeat(4), 3)).toBe(true);
    expect(exceedsCodePoints('abcd', 3)).toBe(true);
    expect(exceedsCodePoints('', 0)).toBe(false);
  });

  it('keeps the first characters without splitting a surrogate pair', () => {
    expect(firstCodePoints('a😀b😀', 3)).toBe('a😀b');
    expect(firstCodePoints('😀'.repeat(5), 2)).toBe('😀😀');
    expect(firstCodePoints('ab', 5)).toBe('ab');
    expect(firstCodePoints(`a${'😀'.repeat(4)}`, 4)).toBe(`a${'😀'.repeat(3)}`);
    expect(firstCodePoints(`a${'😀'.repeat(4)}`, 4).isWellFormed()).toBe(true);
  });
});

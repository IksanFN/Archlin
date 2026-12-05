import { describe, expect, it } from 'vitest';
import { exceedsCodePoints, firstCodePoints, visibleText } from './text';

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

describe('visibleText', () => {
  it('drops characters that render nothing, so a label of only bidi marks is empty', () => {
    expect(visibleText('‎')).toBe('');
    expect(visibleText('​﻿ ‏')).toBe('');
    expect(visibleText('‮Grup WA‬')).toBe('Grup WA');
    expect(visibleText('a\u0000b')).toBe('ab');
  });

  it('collapses whitespace and keeps emoji sequences whole', () => {
    expect(visibleText('  Grup\tWA \n Tim  ')).toBe('Grup WA Tim');
    expect(visibleText('Tim \u{1F469}‍\u{1F4BB}')).toBe('Tim \u{1F469}‍\u{1F4BB}');
    const england = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';
    expect(visibleText(england)).toBe(england);
  });
});

import { describe, expect, it } from 'vitest';
import { HEADLINE_OPTIONS, parseHeadline, plainSnippet } from './snippet';

describe('parseHeadline', () => {
  it('turns headline markers into marked parts and never returns html', () => {
    expect(parseHeadline('jalankan \u0002pg_restore\u0003 <b>x</b>')).toEqual([
      { text: 'jalankan ', mark: false },
      { text: 'pg_restore', mark: true },
      { text: ' <b>x</b>', mark: false },
    ]);
  });

  it('drops empty parts and collapses repeated whitespace', () => {
    expect(parseHeadline('\u0002a\u0003\u0002\u0003  b \n\n c')).toEqual([
      { text: 'a', mark: true },
      { text: ' b c', mark: false },
    ]);
  });

  it('returns nothing for empty text', () => {
    expect(parseHeadline('')).toEqual([]);
  });
});

describe('HEADLINE_OPTIONS', () => {
  it('quotes the fragment delimiter for ts_headline', () => {
    expect(HEADLINE_OPTIONS).toBe(
      'StartSel=\u0002,StopSel=\u0003,MaxFragments=2,MinWords=8,MaxWords=18,FragmentDelimiter=" … "',
    );
  });
});

describe('plainSnippet', () => {
  it('cuts at a word boundary', () => {
    expect(plainSnippet('satu dua tiga empat', 9)).toEqual([{ text: 'satu dua…', mark: false }]);
  });

  it('keeps short text whole and collapses whitespace', () => {
    expect(plainSnippet(' satu \n dua ')).toEqual([{ text: 'satu dua', mark: false }]);
  });

  it('returns nothing for blank text', () => {
    expect(plainSnippet('')).toEqual([]);
    expect(plainSnippet('  \n ')).toEqual([]);
  });

  it('cuts a first word that alone exceeds the limit', () => {
    expect(plainSnippet('abcdefghij kl', 4)).toEqual([{ text: 'abcd…', mark: false }]);
  });

  it('never splits an astral character', () => {
    expect(plainSnippet('\u{1D4D0}'.repeat(10), 3)).toEqual([{ text: '\u{1D4D0}\u{1D4D0}\u{1D4D0}…', mark: false }]);
  });
});

import { describe, expect, it } from 'vitest';
import { parseQuery, toTsQueries } from './query-parser';

describe('parseQuery', () => {
  it('reads terms, phrases and exclusions', () => {
    expect(parseQuery('Deploy "rilis akhir" -legacy prod')).toMatchObject({
      terms: ['deploy', 'prod'],
      phrases: [['rilis', 'akhir']],
      excluded: ['legacy'],
      text: 'deploy prod rilis akhir',
      hasPositive: true,
    });
    expect(toTsQueries(parseQuery('Deploy "rilis akhir" -legacy'))).toEqual({
      positive: 'deploy:* & (rilis <-> akhir)',
      excluded: 'legacy',
      phrase: '(rilis <-> akhir)',
    });
  });

  it('drops tsquery operators and unbalanced quotes', () => {
    expect(parseQuery(`a&b | !(c):* <-> d' \\ "e f`)).toMatchObject({
      terms: ['a', 'b', 'c', 'd', 'e', 'f'],
      phrases: [],
      excluded: [],
    });
  });

  it.each([
    ['', true],
    ['!!! ??? ...', true],
    ['-legacy', false],
    ['😀', true],
  ])('%j isEmpty=%s', (q, empty) => {
    expect(parseQuery(q).isEmpty).toBe(empty);
  });

  it('an exclusion-only query has no positive part', () => {
    expect(parseQuery('-legacy')).toMatchObject({ hasPositive: false, excluded: ['legacy'] });
  });

  it('caps length, token size and token count', () => {
    expect(parseQuery('x'.repeat(500)).terms[0]).toHaveLength(64);
    expect(parseQuery(Array.from({ length: 50 }, (_, i) => `w${i}`).join(' ')).terms).toHaveLength(32);
  });

  it('counts code points so astral characters are never split', () => {
    const astral = '\u{1D4D0}';
    const [term] = parseQuery(astral.repeat(70)).terms;
    expect(Array.from(term ?? '')).toHaveLength(64);
    const cut = parseQuery(`${'a'.repeat(199)}${astral}${astral}`).terms[0] ?? '';
    expect(cut).toHaveLength(64);
    expect(cut.includes('�')).toBe(false);
  });

  it('drops duplicates and reads a hyphen inside a word as a separator', () => {
    expect(parseQuery('Foo foo FOO-bar').terms).toEqual(['foo', 'bar']);
  });
});

describe('toTsQueries', () => {
  it('returns nulls for an empty query', () => {
    expect(toTsQueries(parseQuery(''))).toEqual({ positive: null, excluded: null, phrase: null });
  });

  it('has no positive part for an exclusion-only query', () => {
    expect(toTsQueries(parseQuery('-legacy -old'))).toEqual({ positive: null, excluded: 'legacy | old', phrase: null });
  });
});

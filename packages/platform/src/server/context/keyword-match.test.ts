import { describe, expect, it } from 'vitest';
import { containsKeyword, foldText } from './keyword-match';

const matches = (text: string, keyword: string) => containsKeyword(foldText(text), foldText(keyword));

describe('keyword matching', () => {
  it('folds diacritics and case', () => {
    expect(foldText('Déploy KÉ Prod')).toBe('deploy ke prod');
  });

  it('matches a keyword with regex characters literally and only at word boundaries', () => {
    expect(matches('pakai c++ di sini', 'c++')).toBe(true);
    expect(matches('deployment besok', 'deploy')).toBe(false);
    expect(matches('pre-deploy dulu', 'deploy')).toBe(true);
    expect(matches('deploy2 jalan', 'deploy')).toBe(false);
    expect(matches('a.b', '.')).toBe(false);
  });

  it('finds a later occurrence when an earlier one sits inside a word', () => {
    expect(matches('redeploy lalu deploy', 'deploy')).toBe(true);
  });

  it('matches multi-word keywords next to emoji', () => {
    expect(matches('Naik ke prod 🚀 sore ini', 'naik ke prod')).toBe(true);
    expect(matches('🚀deploy🚀', 'deploy')).toBe(true);
  });

  it('treats letters outside the basic plane as letters', () => {
    // U+20000 is a letter that takes two UTF-16 units.
    expect(matches('\u{20000}deploy', 'deploy')).toBe(false);
    expect(matches('deploy\u{20000}', 'deploy')).toBe(false);
  });

  it('never matches a keyword that folds to nothing', () => {
    expect(matches('apa saja', '́́')).toBe(false);
  });

  it('scans a million-character text in under 200 ms', () => {
    const text = foldText('haha '.repeat(200_000));
    const started = performance.now();
    expect(containsKeyword(text, 'deploy')).toBe(false);
    expect(containsKeyword(text, 'aha')).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

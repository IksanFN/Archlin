import { describe, expect, it } from 'vitest';
import { suggestTitle } from './capture-title';

describe('suggestTitle', () => {
  it('uses the first line cut at a word boundary within sixty characters', () => {
    expect(
      suggestTitle('\n  Server prod down sejak jam 9 pagi, mohon cek koneksi database utama sekarang juga\nbaris dua', null),
    ).toBe('Server prod down sejak jam 9 pagi, mohon cek koneksi');
  });

  it('keeps a line that ends exactly on the sixtieth character', () => {
    const line = `${'a'.repeat(29)} ${'b'.repeat(30)}`;
    expect(suggestTitle(`${line} lagi`, null)).toBe(line);
  });

  it('hard-cuts one long word without splitting an emoji, and falls back to the URL host', () => {
    expect([...suggestTitle('a'.repeat(80), null)]).toHaveLength(60);
    expect([...suggestTitle('🚀'.repeat(80), null)]).toHaveLength(60);
    expect(suggestTitle('', 'https://status.example.id/incident/42')).toBe('status.example.id');
    expect(suggestTitle('   ‎ ', null)).toBe('');
  });
});

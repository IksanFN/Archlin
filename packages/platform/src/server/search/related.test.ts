import { describe, expect, it } from 'vitest';
import { RELATED_TERMS, relatedTerms } from './related';

describe('relatedTerms', () => {
  it('leaves out common words and numbers, which match nearly every note', () => {
    expect(relatedTerms('Tolong cek yang ini dan itu untuk server 2026 jam 14 nginx db01 sudah mati')).toEqual([
      'server',
      'nginx',
      'db01',
      'mati',
    ]);
  });

  it('keeps a long specific word that comes after many short ones', () => {
    const short = Array.from({ length: RELATED_TERMS + 4 }, (_, i) => `kt${String.fromCharCode(97 + i)}`).join(' ');
    expect(relatedTerms(`${short} kubernetes`)).toContain('kubernetes');
  });

  it('keeps the first appearance order among words of one length', () => {
    expect(relatedTerms('beta alfa gama')).toEqual(['beta', 'alfa', 'gama']);
  });
});

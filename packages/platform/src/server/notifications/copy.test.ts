import { describe, expect, it } from 'vitest';
import type { DigestCounts } from '../../contracts';
import { digestBody, loginBody } from './copy';

const counts = (sections: [string, number][]): DigestCounts => ({
  total: sections.reduce((sum, [, count]) => sum + count, 0),
  sections: sections.map(([label, count]) => ({ sectionId: `x.${label}`, label, count })),
});

describe('notification copy', () => {
  it('writes the digest body from the section counts', () => {
    expect(digestBody(counts([['wajib dibaca', 2], ['review', 3], ['inbox', 4]]))).toBe('2 wajib dibaca · 3 review · 4 inbox');
    expect(loginBody('Chrome di Android', '14:05')).toBe('Chrome di Android · 14.05');
  });

  it('keeps the digest body within the 200 characters an intent holds, dropping whole sections', () => {
    const long = 'ü'.repeat(95);
    expect(digestBody(counts([['review', 1], [long, 2], [long, 3]]))).toBe(`1 review · 2 ${long}`);
    expect([...digestBody(counts([['x'.repeat(300), 1]]))]).toHaveLength(200);
  });
});

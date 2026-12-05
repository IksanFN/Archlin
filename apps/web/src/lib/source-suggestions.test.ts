import { describe, expect, it } from 'vitest';
import { matchingSources, sourceSuggestions } from './source-suggestions';

describe('source label suggestions', () => {
  it('puts the label last used on this device first, without repeating it', () => {
    expect(sourceSuggestions('Grup WA Tim Infra', ['Pak Rudi', 'Grup WA Tim Infra'])).toEqual(['Grup WA Tim Infra', 'Pak Rudi']);
    expect(sourceSuggestions(null, ['Pak Rudi'])).toEqual(['Pak Rudi']);
  });

  it('matches by prefix without minding case, and offers nothing already typed in full', () => {
    const all = ['WA · Pak Rudi', 'WA · Pak Rahmat', 'Grup WA Tim Infra'];
    expect(matchingSources(all, 'wa · pak r')).toEqual(['WA · Pak Rudi', 'WA · Pak Rahmat']);
    expect(matchingSources(all, 'Grup WA Tim Infra')).toEqual([]);
    expect(matchingSources(all, 'Rudi')).toEqual([]);
  });

  it('shows at most ten, even for an empty field', () => {
    const many = Array.from({ length: 12 }, (_, index) => `Label ${index + 1}`);
    expect(matchingSources(many, '')).toEqual(many.slice(0, 10));
  });
});

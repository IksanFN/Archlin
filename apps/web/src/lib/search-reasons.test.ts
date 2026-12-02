import { describe, expect, it } from 'vitest';
import { reasonLabels } from './search-reasons';

const labels = { keyword: 'Kata', alias: 'Alias', fuzzy: 'Ejaan mirip', semantic: 'Cocok secara makna' } as const;
const kindReason = { 'kb.attachment': 'Isi lampiran' };

describe('reasonLabels', () => {
  it('orders reasons semantic, alias, keyword, fuzzy whatever order they arrive in', () => {
    expect(reasonLabels(['fuzzy', 'keyword', 'semantic', 'alias'], 'kb.page', labels, kindReason)).toEqual([
      'Cocok secara makna',
      'Alias',
      'Kata',
      'Ejaan mirip',
    ]);
  });

  it('adds the kind reason after the match reasons', () => {
    expect(reasonLabels(['keyword'], 'kb.attachment', labels, kindReason)).toEqual(['Kata', 'Isi lampiran']);
  });

  it('gives a kind reason even when nothing matched, such as a browse result', () => {
    expect(reasonLabels([], 'kb.attachment', labels, kindReason)).toEqual(['Isi lampiran']);
    expect(reasonLabels([], 'kb.page', labels, kindReason)).toEqual([]);
  });
});

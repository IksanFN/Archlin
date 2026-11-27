import { describe, expect, it } from 'vitest';
import { fuseRrf, type RankedHit } from './fusion';

const hit = (id: string): RankedHit => ({ entityId: id, score: 1, snippet: null, alias: false });

describe('fuseRrf', () => {
  it('adds weighted reciprocal ranks and keeps the strategies that found each entity', () => {
    const fused = fuseRrf([
      { id: 'fulltext', weight: 1, hits: [hit('a'), hit('b')] },
      { id: 'fuzzy', weight: 0.6, hits: [hit('b')] },
      { id: 'semantic', weight: 1, hits: [hit('c'), hit('a')] },
    ]);
    expect(fused.map((h) => h.entityId)).toEqual(['a', 'b', 'c']);
    expect(fused[0]).toMatchObject({ strategies: ['fulltext', 'semantic'], score: 1 / 61 + 1 / 62 });
  });

  it('breaks ties by best rank then by id and skips zero weights', () => {
    const fused = fuseRrf([
      { id: 'fulltext', weight: 1, hits: [hit('z'), hit('b')] },
      { id: 'semantic', weight: 1, hits: [hit('b'), hit('z')] },
      { id: 'fuzzy', weight: 0, hits: [hit('ghost'), hit('a')] },
    ]);
    expect(fused.map((h) => h.entityId)).toEqual(['b', 'z']);
    expect(fused[0]?.score).toBe(fused[1]?.score);
  });

  it('orders equal scores by the better best rank', () => {
    const fused = fuseRrf(
      [
        { id: 'fulltext', weight: 1, hits: [hit('z'), hit('a')] },
        { id: 'semantic', weight: 1, hits: [hit('zz'), hit('a')] },
      ],
      0,
    );
    // z and a both score 1; z ranks first somewhere, so it beats a despite a's smaller id
    expect(fused.map((h) => h.entityId)).toEqual(['z', 'zz', 'a']);
    expect(fused[0]?.score).toBe(fused[2]?.score);
  });

  it('ORs the alias flag and collects snippets per strategy', () => {
    const snippet = [{ text: 'hi', mark: true }];
    const fused = fuseRrf([
      { id: 'fulltext', weight: 1, hits: [{ entityId: 'a', score: 1, snippet, alias: true }] },
      { id: 'semantic', weight: 1, hits: [hit('a')] },
    ]);
    expect(fused).toHaveLength(1);
    expect(fused[0]).toMatchObject({ alias: true, snippets: { fulltext: snippet } });
  });
});

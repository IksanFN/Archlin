import { describe, expect, it } from 'vitest';
import { pickRediscover } from './rediscover-pick';
import type { RediscoverCandidate } from './rediscover-pick';

const candidates = (count: number): RediscoverCandidate[] =>
  Array.from({ length: count }, (_, index) => ({
    entityId: `00000000-0000-7000-8000-${String(index).padStart(12, '0')}`,
    starred: true,
    scheduled: false,
    backlinks: 0,
    lastViewedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  }));

const ids = (picked: RediscoverCandidate[]) => picked.map((candidate) => candidate.entityId);

describe('pickRediscover', () => {
  it('picks the same three for the same day whatever the input order', () => {
    const pool = candidates(20);
    expect(pickRediscover(pool, '2026-12-11', 3)).toHaveLength(3);
    expect(pickRediscover([...pool].reverse(), '2026-12-11', 3)).toEqual(pickRediscover(pool, '2026-12-11', 3));
  });

  it('picks a different set on another day', () => {
    const pool = candidates(20);
    expect(ids(pickRediscover(pool, '2026-12-12', 3))).not.toEqual(ids(pickRediscover(pool, '2026-12-11', 3)));
  });

  it('returns fewer when fewer qualify', () => {
    expect(pickRediscover(candidates(2), '2026-12-11', 3)).toHaveLength(2);
    expect(pickRediscover([], '2026-12-11', 3)).toEqual([]);
  });
});

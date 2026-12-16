import { createHash } from 'node:crypto';

export const REDISCOVER_CANDIDATES_MAX = 500;

export interface RediscoverCandidate {
  entityId: string;
  starred: boolean;
  scheduled: boolean;
  backlinks: number;
  lastViewedAt: Date | null;
  createdAt: Date;
}

// Sorted by a hash of day and id, so the pick is stable all day and changes the next one.
export function pickRediscover(
  candidates: readonly RediscoverCandidate[],
  today: string,
  limit: number,
): RediscoverCandidate[] {
  return candidates
    .map((candidate) => ({
      candidate,
      rank: createHash('sha256').update(`${today}:${candidate.entityId}`).digest('hex'),
    }))
    .sort((a, b) => (a.rank < b.rank ? -1 : 1))
    .slice(0, limit)
    .map(({ candidate }) => candidate);
}

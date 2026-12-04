import type { SearchStrategyId, SnippetPart } from '../../contracts';

export const RRF_K = 60;

const STRATEGY_ORDER: readonly SearchStrategyId[] = ['fulltext', 'fuzzy', 'semantic'];

export interface RankedHit {
  entityId: string;
  score: number;
  snippet: SnippetPart[] | null;
  alias: boolean;
}

export interface StrategyResult {
  id: SearchStrategyId;
  weight: number;
  hits: RankedHit[];
}

export interface FusedHit {
  entityId: string;
  score: number;
  strategies: SearchStrategyId[];
  alias: boolean;
  snippets: Partial<Record<SearchStrategyId, SnippetPart[]>>;
}

interface Accumulator extends FusedHit {
  bestRank: number;
}

export function fuseRrf(results: readonly StrategyResult[], k: number = RRF_K): FusedHit[] {
  const merged = new Map<string, Accumulator>();
  const ordered = STRATEGY_ORDER.flatMap((id) => results.filter((result) => result.id === id));
  for (const result of ordered) {
    if (result.weight <= 0) continue;
    result.hits.forEach((hit, index) => {
      const rank = index + 1;
      const entry = merged.get(hit.entityId) ?? {
        entityId: hit.entityId,
        score: 0,
        strategies: [],
        alias: false,
        snippets: {},
        bestRank: rank,
      };
      entry.score += result.weight / (k + rank);
      entry.bestRank = Math.min(entry.bestRank, rank);
      entry.alias ||= hit.alias;
      if (!entry.strategies.includes(result.id)) entry.strategies.push(result.id);
      if (hit.snippet !== null && entry.snippets[result.id] === undefined) entry.snippets[result.id] = hit.snippet;
      merged.set(hit.entityId, entry);
    });
  }
  return [...merged.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.bestRank - b.bestRank ||
        (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0),
    )
    .map(({ entityId, score, strategies, alias, snippets }) => ({ entityId, score, strategies, alias, snippets }));
}

// The model scores unrelated text near the threshold, so a query with no answer filled the page with semantic-only
// hits; only the best few stay, and nothing a word strategy found is dropped.
export const SEMANTIC_ONLY_LIMIT = 5;

export function limitSemanticOnly(hits: readonly FusedHit[], max: number): FusedHit[] {
  let kept = 0;
  return hits.filter((hit) => {
    if (hit.strategies.length !== 1 || hit.strategies[0] !== 'semantic') return true;
    kept += 1;
    return kept <= max;
  });
}

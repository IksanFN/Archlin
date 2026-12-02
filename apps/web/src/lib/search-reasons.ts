import type { SearchReason } from '@archlin/platform/contracts';

const REASON_ORDER: readonly SearchReason[] = ['semantic', 'alias', 'keyword', 'fuzzy'];

export function reasonLabels(
  reasons: readonly SearchReason[],
  kind: string,
  labels: Readonly<Record<SearchReason, string>>,
  kindReason: Readonly<Record<string, string>>,
): string[] {
  const shown = REASON_ORDER.filter((reason) => reasons.includes(reason)).map((reason) => labels[reason]);
  const fromKind = kindReason[kind];
  return fromKind === undefined ? shown : [...shown, fromKind];
}

import type { SearchHit } from '@archlin/platform/contracts';
import { messages } from '~/i18n/id';
import { reasonLabels } from '~/lib/search-reasons';

const copy = messages.search;

// Text only on purpose: a match reason is a fact about the query, not a feature to advertise.
export function ReasonChips({ hit }: { hit: Pick<SearchHit, 'reasons' | 'kind'> }) {
  const labels = reasonLabels(hit.reasons, hit.kind, copy.reasons, copy.kindReason);
  if (labels.length === 0) return null;
  return (
    <ul aria-label={copy.matchReasons} className="flex flex-wrap gap-1.5">
      {labels.map((label) => (
        <li
          key={label}
          className="inline-flex h-6 items-center rounded-pill border border-line-strong px-2.5 text-micro text-fg-secondary"
        >
          {label}
        </li>
      ))}
    </ul>
  );
}

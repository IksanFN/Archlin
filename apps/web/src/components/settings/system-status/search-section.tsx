import type { SystemStatus } from '@archlin/platform/contracts';
import { cn } from '@archlin/ui/lib/utils';
import { messages } from '~/i18n/id';
import { ReindexDialog } from './reindex-dialog';

const copy = messages.systemStatus;
const COUNT_FORMAT = new Intl.NumberFormat('id-ID');

interface SearchSectionProps {
  search: SystemStatus['search'];
  onReindexQueued: () => Promise<void>;
  onUnauthorized: () => void;
  onBusyChange: (busy: boolean) => void;
}

export function SearchSection({ search, onReindexQueued, onUnauthorized, onBusyChange }: SearchSectionProps) {
  const coverageKnown = search.coverage !== null;
  const clampedCoverage = search.coverage === null ? 0 : Math.min(1, Math.max(0, search.coverage));
  const percent = Math.round(clampedCoverage * 100);
  const coverageText = coverageKnown ? `${percent}%` : copy.search.coverageUnknown;
  const coverageValueText = coverageKnown
    ? `${percent}%`
    : search.modelKey === null
      ? copy.modelStatus.off
      : copy.search.coverageNoDocuments;

  return (
    <section aria-label={copy.sections.search} className="border-b border-line-subtle py-7">
      <h2 className="mb-4 font-mono text-micro font-medium uppercase tracking-[0.04em] text-fg-muted">
        {copy.sections.search}
      </h2>

      <div className="flex flex-col gap-5">
        <div>
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-small text-fg-muted">{copy.search.modelLabel}</span>
            <span className={cn('text-small font-medium', search.webModel === 'error' ? 'text-danger' : 'text-fg')}>
              {copy.modelStatus[search.webModel]}
            </span>
          </div>
          {search.modelKey === null ? null : (
            <p className="mt-1 break-all font-mono text-micro text-fg-muted">{search.modelKey}</p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-small text-fg">{copy.search.coverageLabel}</span>
            <span className="font-mono text-small text-fg-muted tabular-nums">{coverageText}</span>
          </div>
          <div
            role="progressbar"
            aria-label={copy.search.coverageLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={coverageKnown ? percent : undefined}
            aria-valuetext={coverageValueText}
            className="h-1.5 w-full overflow-hidden rounded-pill bg-surface-hover"
          >
            <div
              data-slot="coverage-fill"
              className="h-full w-full origin-left rounded-pill bg-inverse transition-transform duration-[200ms] ease-out motion-reduce:transition-none"
              style={{ transform: `scaleX(${clampedCoverage})` }}
            />
          </div>
        </div>

        <dl className="flex flex-col gap-2.5">
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-small text-fg-muted">{copy.search.documents}</dt>
            <dd className="font-mono text-small text-fg tabular-nums">{COUNT_FORMAT.format(search.documents)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-small text-fg-muted">{copy.search.pending}</dt>
            <dd className="font-mono text-small text-fg tabular-nums">{COUNT_FORMAT.format(search.pending)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-small text-fg-muted">{copy.search.failed}</dt>
            <dd className={cn('font-mono text-small tabular-nums', search.failed > 0 ? 'text-attention' : 'text-fg')}>
              {COUNT_FORMAT.format(search.failed)}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-small text-fg-muted">{copy.search.truncated}</dt>
            <dd className="font-mono text-small text-fg tabular-nums">{COUNT_FORMAT.format(search.truncated)}</dd>
          </div>
        </dl>

        <div>
          <ReindexDialog onQueued={onReindexQueued} onUnauthorized={onUnauthorized} onBusyChange={onBusyChange} />
        </div>
      </div>
    </section>
  );
}

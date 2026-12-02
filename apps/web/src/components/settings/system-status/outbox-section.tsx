import type { SystemStatus } from '@archlin/platform/contracts';
import { cn } from '@archlin/ui/lib/utils';
import { messages } from '~/i18n/id';
import { formatRelative } from '~/lib/format-time';

const copy = messages.systemStatus;
const COUNT_FORMAT = new Intl.NumberFormat('id-ID');

interface OutboxSectionProps {
  outbox: SystemStatus['outbox'];
  now: Date;
}

export function OutboxSection({ outbox, now }: OutboxSectionProps) {
  return (
    <section aria-label={copy.sections.outbox} className="border-b border-line-subtle py-7">
      <h2 className="mb-4 font-mono text-micro font-medium uppercase tracking-[0.04em] text-fg-muted">
        {copy.sections.outbox}
      </h2>
      <dl className="flex flex-col gap-2.5">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-small text-fg-muted">{copy.outbox.pending}</dt>
          <dd className="text-right text-small">
            {outbox.pending === 0 ? (
              <span className="text-fg">{copy.outbox.none}</span>
            ) : (
              <>
                <span className="font-mono text-fg tabular-nums">{COUNT_FORMAT.format(outbox.pending)}</span>
                {outbox.oldestPendingAt === null ? null : (
                  <span className="text-fg-muted">
                    {' · '}
                    {copy.outbox.oldest(formatRelative(new Date(outbox.oldestPendingAt), now))}
                  </span>
                )}
              </>
            )}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-small text-fg-muted">{copy.outbox.blocked}</dt>
          <dd className={cn('font-mono text-small tabular-nums', outbox.blocked > 0 ? 'text-attention' : 'text-fg')}>
            {COUNT_FORMAT.format(outbox.blocked)}
          </dd>
        </div>
      </dl>
    </section>
  );
}

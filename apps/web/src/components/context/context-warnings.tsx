import type { ContextEntry } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { WarningIcon } from '@phosphor-icons/react/ssr';
import { Link } from '@tanstack/react-router';
import { messages } from '~/i18n/id';

const copy = messages.context;

export function ContextWarnings({ warnings }: { warnings: readonly ContextEntry[] }) {
  if (warnings.length === 0) return null;
  return (
    <section aria-label={copy.warningsLabel} className="flex flex-col gap-2">
      {warnings.map((entry) => (
        <div key={entry.entity.id} className="flex items-start gap-3 rounded-md bg-attention-soft px-4 py-3">
          <WarningIcon aria-hidden="true" size={18} className="mt-px shrink-0 text-attention" />
          <p className="min-w-0 flex-1 text-small break-words text-fg">
            {copy.readFirst}{' '}
            <Link
              to="/s/$spaceSlug/p/$entityId"
              params={{ spaceSlug: entry.entity.spaceSlug, entityId: entry.entity.id }}
              className="rounded-sm font-medium underline underline-offset-2"
            >
              {entry.entity.title === '' ? messages.page.untitled : entry.entity.title}
            </Link>
            .{entry.message === null ? null : ` ${entry.message}`}
          </p>
          {/* The rule that raised it; a phone has no room for it. */}
          <span className="hidden max-w-[40%] shrink-0 truncate font-mono text-micro tracking-[0.04em] text-fg-secondary uppercase nav:block">
            {entry.reasons[0]}
          </span>
        </div>
      ))}
    </section>
  );
}

// A rule that could not be checked is said so, since a silent page would read as "nothing to heed".
export function WarningsUnavailable({ onRetry }: { onRetry(): void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <InlineStatus variant="attention" className="min-w-0 flex-1 basis-48">
        {copy.warningsFailed}
      </InlineStatus>
      <Button variant="ghost" onClick={onRetry}>
        {messages.common.retry}
      </Button>
    </div>
  );
}

import type { SystemStatus } from '@archlin/platform/contracts';
import { cn } from '@archlin/ui/lib/utils';
import { CheckCircleIcon, WarningIcon } from '@phosphor-icons/react/ssr';
import { messages } from '~/i18n/id';
import { formatRelative } from '~/lib/format-time';

const copy = messages.systemStatus;

interface WorkerSectionProps {
  worker: SystemStatus['worker'];
  now: Date;
}

export function WorkerSection({ worker, now }: WorkerSectionProps) {
  const seenRelative = worker.seenAt === null ? null : formatRelative(new Date(worker.seenAt), now);
  let statusLine: string;
  if (worker.state === 'running' && seenRelative !== null) statusLine = copy.worker.running(seenRelative);
  else if (worker.state === 'stale' && seenRelative !== null) statusLine = copy.worker.stale(seenRelative);
  else statusLine = copy.worker.neverSeen;

  return (
    <section aria-label={copy.sections.worker} className="border-b border-line-subtle py-7">
      <h2 className="mb-4 font-mono text-micro font-medium uppercase tracking-[0.04em] text-fg-muted">
        {copy.sections.worker}
      </h2>
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-2.5">
          {worker.state === 'running' ? (
            <CheckCircleIcon aria-hidden="true" size={18} className="mt-0.5 shrink-0 text-success" />
          ) : (
            <WarningIcon aria-hidden="true" size={18} className="mt-0.5 shrink-0 text-attention" />
          )}
          <p className="text-small font-medium text-fg">{statusLine}</p>
        </div>
        {worker.embedding === null ? null : (
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-small text-fg-muted">{copy.worker.modelLabel}</span>
            <span className={cn('text-small font-medium', worker.embedding === 'error' ? 'text-danger' : 'text-fg')}>
              {copy.modelStatus[worker.embedding]}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

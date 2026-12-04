import type { SystemStatus } from '@archlin/platform/contracts';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { messages } from '~/i18n/id';
import { formatBytes } from '~/lib/format-bytes';
import { formatRelative } from '~/lib/format-time';

const copy = messages.systemStatus;
const COUNT_FORMAT = new Intl.NumberFormat('id-ID');

export function StorageSection({ storage }: { storage: SystemStatus['storage'] }) {
  return (
    <section aria-label={copy.sections.storage} className="border-b border-line-subtle py-7">
      <h2 className="mb-4 font-mono text-micro font-medium uppercase tracking-[0.04em] text-fg-muted">
        {copy.sections.storage}
      </h2>
      <dl className="flex flex-col gap-2.5">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-small text-fg-muted">{copy.storage.database}</dt>
          <dd className="font-mono text-small text-fg tabular-nums">{formatBytes(storage.databaseBytes)}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-small text-fg-muted">{copy.storage.files}</dt>
          <dd className="text-right text-small">
            <span className="font-mono text-fg tabular-nums">{formatBytes(storage.fileBytes)}</span>
            <span className="text-fg-muted">
              {' · '}
              {copy.storage.fileCount(COUNT_FORMAT.format(storage.fileCount))}
            </span>
          </dd>
        </div>
      </dl>
    </section>
  );
}

export function BackupSection({ backup, now }: { backup: SystemStatus['backup']; now: Date }) {
  return (
    <section aria-label={copy.sections.backup} className="border-b border-line-subtle py-7">
      <h2 className="mb-4 font-mono text-micro font-medium uppercase tracking-[0.04em] text-fg-muted">
        {copy.sections.backup}
      </h2>
      {backup.lastFinishedAt === null || backup.lastSizeBytes === null ? (
        <InlineStatus variant="attention">{copy.backup.empty}</InlineStatus>
      ) : (
        <dl className="flex flex-col gap-2.5">
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-small text-fg-muted">{copy.backup.lastLabel}</dt>
            <dd className="text-right text-small">
              <span className="text-fg">{formatRelative(new Date(backup.lastFinishedAt), now)}</span>
              <span className="text-fg-muted">{' · '}</span>
              <span className="font-mono text-fg tabular-nums">{formatBytes(backup.lastSizeBytes)}</span>
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}

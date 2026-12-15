import type { Briefing, BriefingEntry, RecentEntity } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { CheckIcon } from '@phosphor-icons/react/ssr';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { KindIcon } from '~/components/search/kind-icon';
import { messages } from '~/i18n/id';
import { clickIntent, formatDay, nextDigest, nextDigestLabel } from '~/lib/briefing-view';
import { EntryLink } from './entry-link';
import type { EntryActionHandler } from './focus-card';

const copy = messages.today;

export function AllDone({
  briefing,
  now,
  rediscover,
  busyKeys,
  isLeaving,
  onAct,
  inbox,
}: {
  briefing: Briefing;
  now: Date;
  rediscover: readonly BriefingEntry[];
  busyKeys: ReadonlySet<string>;
  isLeaving: (key: string) => boolean;
  onAct: EntryActionHandler;
  // What still waits in the Inbox sits above the suggestions, which are optional.
  inbox: ReactNode;
}) {
  return (
    <>
      <div className="mt-10">
        <span className="flex size-11 items-center justify-center rounded-pill bg-surface">
          <CheckIcon aria-hidden="true" size={20} className="text-success" />
        </span>
        <h2 className="mt-5 text-h3 text-fg nav:text-h2">{copy.allDone}</h2>
        <p className="mt-3 text-body text-fg-muted">{nextDigestLabel(nextDigest(briefing, now), briefing.today)}</p>
        {briefing.nextDueOn === null ? null : (
          <p className="text-body text-fg-muted">{copy.nearestReview(formatDay(briefing.nextDueOn))}</p>
        )}
      </div>
      {inbox}
      {rediscover.length === 0 ? null : (
        <section aria-label={copy.rediscover} className="mt-12">
          <div className="flex items-baseline justify-between border-b border-line-subtle pb-2.5">
            <h2 className="font-mono text-micro tracking-[0.04em] text-fg-muted uppercase">{copy.rediscover}</h2>
            <span className="font-mono text-micro text-fg-muted">{rediscover.length}</span>
          </div>
          <ul>
            {rediscover.map((entry) => (
              <ForgottenRow key={entry.key} entry={entry} busy={busyKeys.has(entry.key)} leaving={isLeaving(entry.key)} onAct={onAct} />
            ))}
          </ul>
        </section>
      )}
      {briefing.recent.length === 0 ? null : <Recent pages={briefing.recent} />}
    </>
  );
}

function ForgottenRow({
  entry,
  busy,
  leaving,
  onAct,
}: {
  entry: BriefingEntry;
  busy: boolean;
  leaving: boolean;
  onAct: EntryActionHandler;
}) {
  return (
    <li data-leaving={leaving ? 'true' : undefined} className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-line-subtle py-4">
      <div className="relative -my-2.5 min-w-0 flex-1 basis-60 py-2.5">
        {entry.entity === null ? null : (
          <>
            <h3 className="text-body font-medium text-fg">
              <EntryLink entity={entry.entity} className="line-clamp-2 rounded-sm break-words hover:underline" />
            </h3>
            {entry.entity.summary === null || entry.entity.summary === '' ? null : (
              <p className="mt-1 line-clamp-2 text-small break-words text-fg-muted">{entry.entity.summary}</p>
            )}
          </>
        )}
        <p className="mt-1 font-mono text-micro tracking-[0.04em] break-words text-fg-muted uppercase">{entry.reason}</p>
      </div>
      {entry.actions.map((action) => (
        <Button
          key={action.id}
          variant="ghost"
          disabled={busy}
          // Full width under the text on a phone, beside it otherwise, and always tall enough to tap.
          className="shrink-0 pointer-coarse:h-11"
          onClick={(event) => {
            const intent = clickIntent(event.detail);
            if (intent !== null) onAct(entry, action.id, intent);
          }}
        >
          {action.label}
        </Button>
      ))}
    </li>
  );
}

function Recent({ pages }: { pages: readonly RecentEntity[] }) {
  return (
    <section aria-label={copy.recent} className="mt-12">
      <h2 className="font-mono text-micro tracking-[0.04em] text-fg-muted uppercase">{copy.recent}</h2>
      <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        {pages.map((page) => (
          <li key={page.id} className="min-w-0">
            <Link
              to="/s/$spaceSlug/p/$entityId"
              params={{ spaceSlug: page.spaceSlug, entityId: page.id }}
              className="flex h-11 items-center gap-2.5 rounded-md border border-line-subtle px-3 text-small text-fg-secondary hover:bg-overlay hover:text-fg"
            >
              <KindIcon kind={page.kind} className="shrink-0 text-fg-muted" />
              <span className="truncate">{page.title === '' ? messages.page.untitled : page.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

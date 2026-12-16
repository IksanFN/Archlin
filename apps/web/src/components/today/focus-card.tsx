import type { BriefingEntry, BriefingSectionView } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { cn } from '@archlin/ui/lib/utils';
import type { Ref } from 'react';
import { KindIcon } from '~/components/search/kind-icon';
import { messages } from '~/i18n/id';
import { actionButtons, clickIntent, isOverdue } from '~/lib/briefing-view';
import { EntryLink } from './entry-link';
import { SectionIcon } from './section-icon';

export interface EntryActionHandler {
  (entry: BriefingEntry, actionId: string, options: { animate: boolean }): void;
}

export function FocusCard({
  entry,
  section,
  busy,
  leaving,
  cardRef,
  onAct,
}: {
  entry: BriefingEntry;
  section: BriefingSectionView | undefined;
  busy: boolean;
  leaving: boolean;
  cardRef: Ref<HTMLElement>;
  onAct: EntryActionHandler;
}) {
  const reason = [section?.label, entry.reason].filter((part) => part !== undefined).join(' · ');
  return (
    <section aria-label={messages.today.next} className="mt-10">
      <h2 className="font-mono text-micro tracking-[0.04em] text-fg-muted uppercase">{messages.today.next}</h2>
      {/* Focusable so focus has somewhere to go once the button that was pressed is gone. */}
      <article
        ref={cardRef}
        tabIndex={-1}
        data-leaving={leaving ? 'true' : undefined}
        className="mt-2.5 rounded-xl bg-surface p-5 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus nav:p-9"
      >
        <p className={cn('flex items-start gap-2 text-small', isOverdue(entry) ? 'text-attention' : 'text-fg-secondary')}>
          <span className="flex h-5 items-center">
            <SectionIcon icon={section?.icon ?? ''} />
          </span>
          <span className="min-w-0 break-words">{reason}</span>
        </p>
        {entry.alsoReasons.map((also) => (
          <p key={also} className="mt-1 pl-6 text-micro text-fg-muted">
            {also}
          </p>
        ))}
        {entry.entity === null ? null : (
          <div className="relative -my-1.5 py-1.5">
            <h3 className="mt-4 text-h3 text-fg nav:text-h2">
              <EntryLink entity={entry.entity} className="line-clamp-3 rounded-sm break-words hover:underline" />
            </h3>
            {entry.entity.summary === null || entry.entity.summary === '' ? null : (
              <p className="mt-3 line-clamp-3 text-body break-words text-fg-muted">{entry.entity.summary}</p>
            )}
            <p className="mt-3 flex items-center gap-2 font-mono text-micro tracking-[0.04em] text-fg-muted uppercase">
              <KindIcon kind={entry.entity.kind} size={14} className="shrink-0" />
              <span className="min-w-0 truncate">{entry.entity.spaceName}</span>
            </p>
          </div>
        )}
        <div className="mt-6 flex flex-wrap gap-2">
          {actionButtons(entry).map(({ action, variant }) => (
            <Button
              key={action.id}
              variant={variant}
              disabled={busy}
              className="h-12 min-w-fit flex-1 nav:h-10 nav:flex-none"
              onClick={(event) => {
                const intent = clickIntent(event.detail);
                if (intent !== null) onAct(entry, action.id, intent);
              }}
            >
              {action.label}
            </Button>
          ))}
        </div>
      </article>
    </section>
  );
}

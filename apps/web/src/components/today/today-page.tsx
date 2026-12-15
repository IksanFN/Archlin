import { PLATFORM_SECTION_IDS } from '@archlin/platform/contracts';
import type { Briefing, BriefingEntry, BriefingSectionView, Viewer } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { toast } from '@archlin/ui/components/sonner';
import { useLeaving } from '@archlin/ui/lib/use-leaving';
import { MAIN_ID } from '@archlin/ui/shell/app-shell';
import { LockSimpleIcon } from '@phosphor-icons/react/ssr';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { messages } from '~/i18n/id';
import { notifyBriefingChanged } from '~/lib/briefing-sync';
import { notifyInboxChanged } from '~/lib/inbox-sync';
import { formatDay, queueRows, sectionSummary, todayView } from '~/lib/briefing-view';
import { messageForError } from '~/lib/client-errors';
import { greetingFor } from '~/lib/greeting';
import { briefingActFn } from '~/server/functions/briefing';
import { AllDone } from './all-done';
import { FocusCard } from './focus-card';
import type { EntryActionHandler } from './focus-card';
import { InboxSummary } from './inbox-summary';
import { ProgressStrip } from './progress-strip';
import { QueueRow } from './queue-row';

const copy = messages.today;
const rise = (index: number): CSSProperties => ({ '--rise-index': index }) as CSSProperties;

export function TodayPage({ briefing, nowIso, viewer }: { briefing: Briefing; nowIso: string; viewer: Viewer }) {
  const now = new Date(nowIso);
  const cardRef = useRef<HTMLElement>(null);
  const act = useBriefingActions(cardRef);
  const view = todayView(briefing, act.removed);
  const sections = new Map(briefing.sections.map((section) => [section.id, section]));
  const orderOf = new Map(briefing.sections.map((section) => [section.id, section.order]));
  const summary = sectionSummary(briefing.sections);

  const inboxBlock =
    view.inbox === null ? (
      <SectionFailures sections={view.failedSections.filter((section) => section.id === PLATFORM_SECTION_IDS.inbox)} />
    ) : (
      <InboxSummary entry={view.inbox} />
    );
  const rows = queueRows(
    view.queue,
    view.failedSections.filter((section) => section.id !== PLATFORM_SECTION_IDS.inbox && section.id !== PLATFORM_SECTION_IDS.rediscover),
    orderOf,
  );
  const rediscoverFailures = view.failedSections.filter((section) => section.id === PLATFORM_SECTION_IDS.rediscover);

  return (
    <div className="flex flex-1 flex-col px-4 pt-6 pb-10 nav:px-12 nav:pt-[88px]">
      <div className="mx-auto w-full max-w-[640px]">
        <header className="rise" style={rise(0)}>
          <div className="flex items-baseline justify-between gap-4">
            <h1 className="min-w-0 text-title text-fg">{formatDay(briefing.today)}</h1>
            {view.total === 0 ? null : (
              // The progress bar below carries the same words for a screen reader.
              <p aria-hidden="true" className="shrink-0 font-mono text-micro tracking-[0.04em] text-fg-muted uppercase">
                <span className="nav:hidden">{copy.progressShort(view.done, view.total)}</span>
                <span className="hidden nav:inline">{copy.progress(view.done, view.total)}</span>
              </p>
            )}
          </div>
          <p className="mt-1.5 text-small text-fg-muted">
            <span>{copy.greeting(greetingFor(now, viewer.timezone), viewer.displayName)}</span>
          </p>
          {summary === '' ? null : <p className="mt-0.5 text-small text-fg-muted">{summary}</p>}
          <ProgressStrip done={view.done} total={view.total} />
        </header>

        <div className="rise" style={rise(1)}>
          {view.allDone ? (
            <AllDone
              briefing={briefing}
              now={now}
              rediscover={view.rediscover}
              busyKeys={act.busy}
              isLeaving={act.isLeaving}
              onAct={act.run}
              inbox={inboxBlock}
            />
          ) : (
            <>
              {view.focus === null ? null : (
                <FocusCard
                  key={view.focus.key}
                  entry={view.focus}
                  section={sections.get(view.focus.section)}
                  busy={act.busy.has(view.focus.key)}
                  leaving={act.isLeaving(view.focus.key)}
                  cardRef={cardRef}
                  onAct={act.run}
                />
              )}
              {rows.length === 0 ? null : (
                <section aria-label={copy.after} className="mt-12">
                  {view.queue.length === 0 ? null : (
                    <div className="flex items-baseline justify-between border-b border-line-subtle pb-2.5">
                      <h2 className="font-mono text-micro tracking-[0.04em] text-fg-muted uppercase">{copy.after}</h2>
                      <span className="font-mono text-micro text-fg-muted">{view.queue.length}</span>
                    </div>
                  )}
                  <ul>
                    {rows.map((row) =>
                      row.type === 'entry' ? (
                        <QueueRow
                          key={row.entry.key}
                          entry={row.entry}
                          section={sections.get(row.entry.section)}
                          busy={act.busy.has(row.entry.key)}
                          leaving={act.isLeaving(row.entry.key)}
                          onAct={act.run}
                        />
                      ) : (
                        <li key={row.section.id} className="border-b border-line-subtle py-3">
                          <SectionFailure section={row.section} />
                        </li>
                      ),
                    )}
                  </ul>
                </section>
              )}
              {inboxBlock}
            </>
          )}
          <SectionFailures sections={rediscoverFailures} />
        </div>
      </div>
      <p className="rise mx-auto mt-auto flex items-center gap-2 pt-16 text-micro text-fg-muted" style={rise(2)}>
        <LockSimpleIcon aria-hidden="true" size={12} />
        {copy.privacyFooter}
      </p>
    </div>
  );
}

// An item leaves the screen at the press and comes back only if the server refuses it.
function useBriefingActions(cardRef: RefObject<HTMLElement | null>) {
  const router = useRouter();
  const navigate = useNavigate();
  const leaving = useLeaving<string>();
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  const restoreFocus = useRef(false);

  // The pressed button leaves with its item; focus moves to what is next instead of falling to the page top.
  useEffect(() => {
    if (!restoreFocus.current || document.activeElement !== document.body) return;
    restoreFocus.current = false;
    (cardRef.current ?? document.getElementById(MAIN_ID))?.focus();
  }, [removed, cardRef]);

  async function perform(entry: BriefingEntry, actionId: string, animate: boolean): Promise<void> {
    // Attached at once, so a refusal that arrives during the exit is not an unhandled rejection.
    const request = briefingActFn({ data: { strategyId: entry.strategyId, itemKey: entry.key, actionId } }).then(
      () => null,
      (error: unknown) => ({ error }),
    );
    if (animate) await leaving.leave(entry.key);
    restoreFocus.current = true;
    setRemoved((current) => new Set(current).add(entry.key));
    const failed = await request;
    if (failed === null) {
      notifyBriefingChanged();
      await router.invalidate();
      return;
    }
    setRemoved((current) => new Set([...current].filter((key) => key !== entry.key)));
    const shown = messageForError(failed.error);
    if (shown.kind === 'redirect_login') await navigate({ to: '/login' });
    else toast.error(shown.kind === 'toast' ? shown.text : messages.errors.invalidField);
  }

  const run: EntryActionHandler = (entry, actionId, { animate }) => {
    if (inFlight.current.has(entry.key)) return;
    inFlight.current.add(entry.key);
    setBusy(new Set(inFlight.current));
    void perform(entry, actionId, animate).finally(() => {
      inFlight.current.delete(entry.key);
      setBusy(new Set(inFlight.current));
    });
  };

  return { removed, busy, run, isLeaving: leaving.isLeaving };
}

function SectionFailures({ sections }: { sections: readonly BriefingSectionView[] }) {
  return sections.map((section) => (
    <div key={section.id} className="mt-6">
      <SectionFailure section={section} />
    </div>
  ));
}

function SectionFailure({ section }: { section: BriefingSectionView }) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);

  async function retry(): Promise<void> {
    setRetrying(true);
    try {
      await router.invalidate();
      // The sidebar counts were taken while this section could not be read.
      notifyBriefingChanged();
      notifyInboxChanged();
    } finally {
      setRetrying(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <InlineStatus variant="attention" className="min-w-0 flex-1 basis-48">
        {copy.sectionFailed(section.label)}
      </InlineStatus>
      <Button variant="ghost" loading={retrying} onClick={() => void retry()}>
        {messages.common.retry}
      </Button>
    </div>
  );
}

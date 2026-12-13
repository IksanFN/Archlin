import { addDays, isWeekend, localTime, PLATFORM_SECTION_IDS } from '@archlin/platform/contracts';
import type { Briefing, BriefingEntry, BriefingSectionView } from '@archlin/platform/contracts';
import { messages } from '../i18n/id';
import { formatToday } from './greeting';

export const PROGRESS_SEGMENTS_MAX = 12;

export interface TodayView {
  focus: BriefingEntry | null;
  queue: BriefingEntry[];
  inbox: BriefingEntry | null;
  rediscover: BriefingEntry[];
  failedSections: BriefingSectionView[];
  done: number;
  total: number;
  allDone: boolean;
}

const isWork = (entry: BriefingEntry): boolean =>
  entry.section !== PLATFORM_SECTION_IDS.inbox && entry.section !== PLATFORM_SECTION_IDS.rediscover;

// Removed keys are entries acted on in this tab and not yet gone from the server answer.
export function todayView(briefing: Briefing, removedKeys: ReadonlySet<string>): TodayView {
  const present = briefing.entries.filter((entry) => !removedKeys.has(entry.key));
  const [focus = null, ...queue] = present.filter(isWork);
  const failedSections = briefing.sections.filter((section) => section.failed);
  const done = briefing.doneToday + briefing.entries.filter((entry) => removedKeys.has(entry.key) && isWork(entry)).length;
  // Inbox and rediscovery are not counted as work, so losing them does not make the day unfinished.
  const workFailed = failedSections.some(
    (section) => section.id !== PLATFORM_SECTION_IDS.inbox && section.id !== PLATFORM_SECTION_IDS.rediscover,
  );
  return {
    focus,
    queue,
    inbox: present.find((entry) => entry.section === PLATFORM_SECTION_IDS.inbox) ?? null,
    rediscover: present.filter((entry) => entry.section === PLATFORM_SECTION_IDS.rediscover),
    failedSections,
    done,
    total: done + (focus === null ? 0 : 1) + queue.length,
    allDone: focus === null && !workFailed,
  };
}

export type QueueItem = { type: 'entry'; entry: BriefingEntry } | { type: 'failed'; section: BriefingSectionView };

// A failed section is shown where its items would have been.
export function queueRows(
  entries: readonly BriefingEntry[],
  failed: readonly BriefingSectionView[],
  orderOf: ReadonlyMap<string, number>,
): QueueItem[] {
  const rows: { order: number; item: QueueItem }[] = [
    ...entries.map((entry) => ({
      order: orderOf.get(entry.section) ?? Number.MAX_SAFE_INTEGER,
      item: { type: 'entry', entry } as const,
    })),
    ...failed.map((section) => ({ order: section.order, item: { type: 'failed', section } as const })),
  ];
  // The sort is stable, so entries keep their order and a failure follows the entries of its own section.
  return rows.sort((a, b) => a.order - b.order).map((row) => row.item);
}

// A review asks one question, so Ingat leads; any other entry offers its first action.
export function primaryActionId(entry: BriefingEntry): string | null {
  return entry.actions.find((action) => action.id === 'remember')?.id ?? entry.actions[0]?.id ?? null;
}

export interface ActionButton {
  action: BriefingEntry['actions'][number];
  variant: 'primary' | 'secondary' | 'ghost';
}

// The frames put the primary action last, so the strategy's order is read backwards.
export function actionButtons(entry: BriefingEntry): ActionButton[] {
  const primary = entry.actions.find((action) => action.id === primaryActionId(entry));
  if (primary === undefined) return [];
  const others = entry.actions.filter((action) => action !== primary).reverse();
  return [...others, primary].map((action, index, all) => ({
    action,
    variant: action === primary ? 'primary' : index === all.length - 2 ? 'secondary' : 'ghost',
  }));
}

export function sectionSummary(sections: readonly BriefingSectionView[]): string {
  return sections
    .filter((section) => section.count > 0 && section.id !== PLATFORM_SECTION_IDS.rediscover)
    .sort((a, b) => a.order - b.order)
    .map((section) => `${section.count} ${section.summaryLabel}`)
    .join(' · ');
}

export function progressSegments(done: number, total: number): { segments: number; filled: number } {
  if (total <= PROGRESS_SEGMENTS_MAX) return { segments: total, filled: done };
  if (done >= total) return { segments: PROGRESS_SEGMENTS_MAX, filled: PROGRESS_SEGMENTS_MAX };
  const share = Math.floor((done / total) * PROGRESS_SEGMENTS_MAX);
  return { segments: PROGRESS_SEGMENTS_MAX, filled: done > 0 ? Math.max(1, share) : 0 };
}

// A calendar day on its own has no zone, so it is read as UTC to keep the same day.
export function formatDay(day: string): string {
  return formatToday(new Date(`${day}T00:00:00Z`), 'UTC');
}

export function nextDigest(
  { today, timezone, digestTime, skipWeekends }: Pick<Briefing, 'today' | 'timezone' | 'digestTime' | 'skipWeekends'>,
  now: Date,
): { day: string; time: string } {
  let day = localTime(now, timezone) < digestTime ? today : addDays(today, 1);
  while (skipWeekends && isWeekend(day)) day = addDays(day, 1);
  return { day, time: digestTime };
}

export function nextDigestLabel(next: { day: string; time: string }, today: string): string {
  const copy = messages.today;
  const weekday = () =>
    new Intl.DateTimeFormat('id-ID', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${next.day}T00:00:00Z`));
  const when = next.day === today ? copy.whenToday : next.day === addDays(today, 1) ? copy.whenTomorrow : weekday();
  return copy.nextDigest(when, next.time.replace(':', '.'));
}

// A double-click's second click would land on whatever slid into this spot, so it is dropped. Keyboard clicks report 0.
export function clickIntent(detail: number): { animate: boolean } | null {
  return detail > 1 ? null : { animate: detail === 1 };
}

// The reminder strategy's priority is the number of days a reminder is past its date.
export function isOverdue(entry: BriefingEntry): boolean {
  return entry.section === PLATFORM_SECTION_IDS.reminders && entry.priority > 0;
}

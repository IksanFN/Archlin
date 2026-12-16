import { PLATFORM_SECTION_IDS } from '@archlin/platform/contracts';
import type { Briefing, BriefingEntry, BriefingSectionView } from '@archlin/platform/contracts';
import { describe, expect, it } from 'vitest';
import {
  actionButtons,
  clickIntent,
  isOverdue,
  nextDigest,
  nextDigestLabel,
  primaryActionId,
  progressSegments,
  queueRows,
  sectionSummary,
  todayView,
} from './briefing-view';

const section = (id: string, order: number, extra: Partial<BriefingSectionView> = {}): BriefingSectionView => ({
  id,
  label: id,
  summaryLabel: id,
  icon: 'cube',
  order,
  failed: false,
  count: 0,
  ...extra,
});

const entry = (key: string, sectionId: string, extra: Partial<BriefingEntry> = {}): BriefingEntry => ({
  key,
  strategyId: 'platform.test',
  section: sectionId,
  reason: 'Alasan',
  alsoReasons: [],
  priority: 0,
  actions: [],
  count: 1,
  entity: null,
  ...extra,
});

const briefing = (extra: Partial<Briefing> = {}): Briefing => ({
  today: '2026-12-11',
  timezone: 'Asia/Jakarta',
  entries: [],
  sections: [
    section(PLATFORM_SECTION_IDS.reminders, 10),
    section(PLATFORM_SECTION_IDS.pinned, 20),
    section(PLATFORM_SECTION_IDS.review, 30),
    section(PLATFORM_SECTION_IDS.inbox, 40),
    section(PLATFORM_SECTION_IDS.rediscover, 50),
  ],
  doneToday: 0,
  recent: [],
  digestTime: '07:30',
  skipWeekends: false,
  nextDueOn: null,
  ...extra,
});

const reminder = entry('once:a:2026-12-11', PLATFORM_SECTION_IDS.reminders);
const pinned = entry('daily:b:2026-12-11', PLATFORM_SECTION_IDS.pinned);
const review = entry('spaced:c:2026-12-11', PLATFORM_SECTION_IDS.review);
const inbox = entry('inbox:2026-12-11', PLATFORM_SECTION_IDS.inbox, { count: 6 });
const forgotten = entry('rediscover:d:2026-12-11', PLATFORM_SECTION_IDS.rediscover);
const none = new Set<string>();

describe('todayView', () => {
  it('takes the first non-inbox, non-rediscover entry as the focus and keeps order for the queue', () => {
    const view = todayView(briefing({ entries: [reminder, pinned, review, inbox, forgotten] }), none);

    expect(view.focus?.key).toBe(reminder.key);
    expect(view.queue.map((item) => item.key)).toEqual([pinned.key, review.key]);
    expect(view.total).toBe(3);
    expect(view.allDone).toBe(false);
  });

  it('separates the inbox summary and Mungkin kamu lupa', () => {
    const view = todayView(briefing({ entries: [reminder, inbox, forgotten] }), none);

    expect(view.inbox?.key).toBe(inbox.key);
    expect(view.rediscover.map((item) => item.key)).toEqual([forgotten.key]);
    expect(view.queue).toEqual([]);
  });

  it('counts done from the server and from removed keys still in the answer', () => {
    const answer = briefing({ entries: [pinned, review, forgotten], doneToday: 2 });
    // The reminder is gone from the answer already, so only the server count holds it; a dismissed suggestion is not work.
    const view = todayView(answer, new Set([pinned.key, reminder.key, forgotten.key]));

    expect(view.done).toBe(3);
    expect(view.total).toBe(4);
    expect(view.focus?.key).toBe(review.key);
    expect(view.rediscover).toEqual([]);
  });

  it('is all done when nothing but inbox and rediscover remains', () => {
    const view = todayView(briefing({ entries: [inbox, forgotten], doneToday: 6 }), none);

    expect(view.focus).toBeNull();
    expect(view.allDone).toBe(true);
    expect([view.done, view.total]).toEqual([6, 6]);
  });

  it('does not call the day done while a section that holds work failed to load', () => {
    const failing = (id: string) =>
      briefing({
        sections: briefing().sections.map((item) => (item.id === id ? { ...item, failed: true } : item)),
      });

    expect(todayView(failing(PLATFORM_SECTION_IDS.review), none).allDone).toBe(false);
    expect(todayView(failing(PLATFORM_SECTION_IDS.inbox), none).allDone).toBe(true);
    expect(todayView(failing(PLATFORM_SECTION_IDS.rediscover), none).allDone).toBe(true);
    expect(todayView(failing(PLATFORM_SECTION_IDS.review), none).failedSections.map((item) => item.id)).toEqual([
      PLATFORM_SECTION_IDS.review,
    ]);
  });

  it('keeps a fixture module section in its order and renders it like any other entry', () => {
    const due = entry('fixture:e:2026-12-11', 'fixture.due');
    const answer = briefing({
      entries: [reminder, due, pinned],
      sections: [...briefing().sections, section('fixture.due', 15, { count: 1 })],
    });

    const view = todayView(answer, none);

    expect([view.focus?.key, ...view.queue.map((item) => item.key)]).toEqual([reminder.key, due.key, pinned.key]);
  });
});

describe('queueRows', () => {
  const order = new Map([
    [PLATFORM_SECTION_IDS.reminders, 10],
    [PLATFORM_SECTION_IDS.pinned, 20],
    [PLATFORM_SECTION_IDS.review, 30],
  ]);
  const broken = [section(PLATFORM_SECTION_IDS.pinned, 20, { failed: true })];

  it('places a failed section where its order says it would have been', () => {
    const rows = queueRows([reminder, review], broken, order);

    expect(rows.map((row) => (row.type === 'entry' ? row.entry.key : row.section.id))).toEqual([
      reminder.key,
      PLATFORM_SECTION_IDS.pinned,
      review.key,
    ]);
  });

  it('puts a failed section after the entries when nothing later exists', () => {
    const rows = queueRows([reminder], broken, order);

    expect(rows.map((row) => row.type)).toEqual(['entry', 'failed']);
  });
});

describe('actions', () => {
  const graded = entry('spaced:c:2026-12-11', PLATFORM_SECTION_IDS.review, {
    actions: [
      { id: 'remember', label: 'Ingat' },
      { id: 'fuzzy', label: 'Samar' },
      { id: 'forgot', label: 'Lupa' },
    ],
  });
  const timed = entry('once:a:2026-12-11', PLATFORM_SECTION_IDS.reminders, {
    actions: [
      { id: 'done', label: 'Tandai selesai' },
      { id: 'snoozeDay', label: 'Tunda ke besok' },
      { id: 'snoozeWeek', label: 'Tunda 1 minggu' },
    ],
  });

  it('picks Ingat as the primary action of a review and the first action otherwise', () => {
    expect(primaryActionId(graded)).toBe('remember');
    expect(primaryActionId(timed)).toBe('done');
    expect(primaryActionId(inbox)).toBeNull();
  });

  it('draws the primary action last, the one beside it second and the rest quiet', () => {
    expect(actionButtons(graded).map(({ action, variant }) => [action.label, variant])).toEqual([
      ['Lupa', 'ghost'],
      ['Samar', 'secondary'],
      ['Ingat', 'primary'],
    ]);
    expect(actionButtons(timed).map(({ action }) => action.id)).toEqual(['snoozeWeek', 'snoozeDay', 'done']);
    expect(actionButtons(inbox)).toEqual([]);
  });
});

describe('sectionSummary', () => {
  it('summarizes the counts per section for the header, without Mungkin kamu lupa', () => {
    const sections = [
      section(PLATFORM_SECTION_IDS.inbox, 40, { summaryLabel: 'inbox', count: 6 }),
      section(PLATFORM_SECTION_IDS.reminders, 10, { summaryLabel: 'pengingat', count: 1 }),
      section(PLATFORM_SECTION_IDS.pinned, 20, { summaryLabel: 'wajib dibaca', count: 2 }),
      section(PLATFORM_SECTION_IDS.review, 30, { summaryLabel: 'review', count: 3 }),
      section(PLATFORM_SECTION_IDS.rediscover, 50, { summaryLabel: 'mungkin kamu lupa', count: 3 }),
    ];

    expect(sectionSummary(sections)).toBe('1 pengingat · 2 wajib dibaca · 3 review · 6 inbox');
    expect(sectionSummary(sections.map((item) => ({ ...item, count: 0 })))).toBe('');
  });
});

describe('progressSegments', () => {
  it('draws one segment per item up to twelve, then a proportion that never claims to be full too early', () => {
    expect(progressSegments(2, 6)).toEqual({ segments: 6, filled: 2 });
    expect(progressSegments(6, 6)).toEqual({ segments: 6, filled: 6 });
    expect(progressSegments(0, 0)).toEqual({ segments: 0, filled: 0 });
    expect(progressSegments(1, 30)).toEqual({ segments: 12, filled: 1 });
    expect(progressSegments(29, 30)).toEqual({ segments: 12, filled: 11 });
    expect(progressSegments(30, 30)).toEqual({ segments: 12, filled: 12 });
  });
});

describe('next digest', () => {
  // Friday 11 December 2026, 08:00 in Jakarta.
  const friday = new Date('2026-12-11T01:00:00Z');
  const at = (skipWeekends: boolean, digestTime = '07:30') => briefing({ skipWeekends, digestTime });

  it('names the next digest day, skipping the weekend when asked', () => {
    const skipped = nextDigest(at(true), friday);
    expect(skipped).toEqual({ day: '2026-12-14', time: '07:30' });
    expect(nextDigestLabel(skipped, '2026-12-11')).toBe('Digest berikutnya Senin pukul 07.30');

    const tomorrow = nextDigest(at(false), friday);
    expect(nextDigestLabel(tomorrow, '2026-12-11')).toBe('Digest berikutnya besok pukul 07.30');

    const later = nextDigest(at(false, '09:00'), friday);
    expect(nextDigestLabel(later, '2026-12-11')).toBe('Digest berikutnya hari ini pukul 09.00');
  });

  it('does not send one on a skipped Saturday even before the time', () => {
    const saturday = new Date('2026-12-11T23:00:00Z');
    expect(nextDigest(briefing({ today: '2026-12-12', skipWeekends: true }), saturday)).toEqual({
      day: '2026-12-14',
      time: '07:30',
    });
  });

  it('reads the time of day in the owner zone, not the server one', () => {
    // 00:00 UTC is 07:00 in Jakarta, so today's 07:30 digest is still ahead.
    expect(nextDigest(at(false), new Date('2026-12-11T00:00:00Z')).day).toBe('2026-12-11');
  });
});

describe('clickIntent', () => {
  it('drops the second click of a double-click and leaves keyboard clicks still', () => {
    expect(clickIntent(1)).toEqual({ animate: true });
    expect(clickIntent(0)).toEqual({ animate: false });
    expect(clickIntent(2)).toBeNull();
  });
});

describe('isOverdue', () => {
  it('marks only a reminder past its date', () => {
    expect(isOverdue(entry('a', PLATFORM_SECTION_IDS.reminders, { priority: 2 }))).toBe(true);
    expect(isOverdue(entry('a', PLATFORM_SECTION_IDS.reminders, { priority: 0 }))).toBe(false);
    expect(isOverdue(entry('a', PLATFORM_SECTION_IDS.review, { priority: 9 }))).toBe(false);
  });
});

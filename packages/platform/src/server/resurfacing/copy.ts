// The only place the server writes resurfacing text: modules contribute strings the web's i18n file cannot reach.
import { daysBetween, INBOX_AGING_DAYS } from '../../contracts';
import type { TriggerType } from '../../contracts';

export const SECTION_COPY = {
  reminders: { label: 'Pengingat', digestLabel: 'pengingat' },
  pinned: { label: 'Wajib dibaca', digestLabel: 'wajib dibaca' },
  review: { label: 'Waktunya diingat', digestLabel: 'review' },
  inbox: { label: 'Inbox', digestLabel: 'inbox' },
  rediscover: { label: 'Mungkin kamu lupa' },
} as const;

export const ACTION_LABELS = {
  done: 'Tandai selesai',
  snoozeDay: 'Tunda ke besok',
  snoozeWeek: 'Tunda 1 minggu',
  read: 'Sudah dibaca',
  remember: 'Ingat',
  fuzzy: 'Samar',
  forgot: 'Lupa',
  mute: 'Jangan tampilkan lagi',
} as const;

export const DAILY_REASON = 'Wajib dibaca setiap hari';
export const BACKLINK_REASONS = { inbound: 'Menautkan ke sini', outbound: 'Ditautkan dari sini' } as const;
export const SIMILAR_REASON = 'Mirip secara makna';

export function onceReason(input: { today: string; dueOn: string; remindAt: string | null }): string {
  if (input.dueOn < input.today) return `Terlambat ${daysBetween(input.dueOn, input.today)} hari`;
  if (input.remindAt !== null) return `Pengingat pukul ${input.remindAt.replace(':', '.')}`;
  return 'Pengingat hari ini';
}

export function spacedReason(input: { step: number; today: string; lastReviewedOn: string | null }): string {
  if (input.lastReviewedOn === null) return 'Review pertama';
  return `Review ke-${input.step + 1} · terakhir ${daysBetween(input.lastReviewedOn, input.today)} hari lalu`;
}

export function inboxReason(input: { open: number; aged: number }): string {
  const open = `${input.open} item belum dirapikan`;
  return input.aged > 0 ? `${open} · ${input.aged} lebih dari ${INBOX_AGING_DAYS} hari` : open;
}

export function rediscoverReason(input: {
  starred: boolean;
  scheduled: boolean;
  backlinks: number;
  idleDays: number | null;
}): string {
  const why = input.starred
    ? 'Berbintang'
    : input.scheduled
      ? 'Punya jadwal review'
      : `Ditautkan dari ${input.backlinks} halaman`;
  const seen = input.idleDays === null ? 'belum pernah dibuka' : `terakhir dilihat ${input.idleDays} hari lalu`;
  return `${why} · ${seen}`;
}

// `name` is the tag or space name, or the keyword itself.
export function ruleReason(type: TriggerType, name: string): string {
  if (type === 'entity') return 'Aturan: halaman ini';
  return `Aturan: ${type === 'keyword' ? 'kata kunci' : type} ${name}`;
}

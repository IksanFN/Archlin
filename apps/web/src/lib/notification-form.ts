import { addDays, localDate, localTime } from '@archlin/platform/contracts';
import type {
  DeliveryStatus,
  NotificationScreen,
  NotificationSettings,
  NotificationSettingsInput,
} from '@archlin/platform/contracts';
import { messages } from '../i18n/id';
import type { PushSupport } from './push-client';

const copy = messages.notificationSettings;

export const TEST_STATUS_POLL_MS = 1_000;
export const TEST_STATUS_POLL_LIMIT = 30;

export interface NotificationFormState {
  digestTime: string;
  quietStart: string;
  quietEnd: string;
  skipWeekends: boolean;
  webpush: boolean;
  email: boolean;
  emailTo: string;
}

export function formFromSettings(settings: NotificationSettings): NotificationFormState {
  return {
    digestTime: settings.digestTime,
    quietStart: settings.quietStart,
    quietEnd: settings.quietEnd,
    skipWeekends: settings.skipWeekends,
    webpush: settings.channels.includes('webpush'),
    email: settings.channels.includes('email'),
    emailTo: settings.emailTo ?? '',
  };
}

export function inputFromForm(form: NotificationFormState): NotificationSettingsInput {
  const channels: NotificationSettingsInput['channels'] = [];
  if (form.webpush) channels.push('webpush');
  if (form.email) channels.push('email');
  const address = form.emailTo.trim();
  return {
    digestTime: form.digestTime,
    quietStart: form.quietStart,
    quietEnd: form.quietEnd,
    skipWeekends: form.skipWeekends,
    channels,
    emailTo: address === '' ? null : address,
  };
}

export function formChanged(form: NotificationFormState, settings: NotificationSettings): boolean {
  return JSON.stringify(inputFromForm(form)) !== JSON.stringify(inputFromForm(formFromSettings(settings)));
}

const clock = (time: string): string => time.replace(':', '.');

export function quietSummary({ quietStart, quietEnd }: Pick<NotificationFormState, 'quietStart' | 'quietEnd'>): string {
  if (quietStart === '' || quietEnd === '') return '';
  if (quietStart === quietEnd) return copy.noQuietHours;
  const span = copy.between(clock(quietStart), clock(quietEnd));
  return quietStart > quietEnd ? copy.overnight(span) : span;
}

export function quietHint(form: Pick<NotificationFormState, 'quietStart' | 'quietEnd'>): string {
  const summary = quietSummary(form);
  if (summary === '') return '';
  return summary === copy.noQuietHours ? `${summary}.` : copy.quietEffect(summary);
}

export type WebPushState = 'active' | 'inactive' | 'unsupported' | 'denied' | 'unconfigured';

export function webPushState(screen: NotificationScreen, support: PushSupport, ownHash: string | null): WebPushState {
  if (support === 'unsupported') return 'unsupported';
  // A worker never seen says nothing about its keys, so only a seen one counts as unable to send.
  const workerCannot = screen.server.workerSeenAt !== null && !screen.server.webpush;
  if (screen.vapidPublicKey === null || workerCannot) return 'unconfigured';
  if (support === 'denied') return 'denied';
  return ownHash !== null && screen.devices.some((device) => device.endpointHash === ownHash) ? 'active' : 'inactive';
}

export async function endpointHash(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type TestBlock = 'off' | 'workerNeverSeen' | 'workerCannotSend';

// A test queued in these states would have no delivery row, so it could never go out later.
export function testBlockedBy(screen: NotificationScreen): TestBlock | null {
  if (!screen.settings.channels.includes('webpush')) return 'off';
  if (screen.server.workerSeenAt === null) return 'workerNeverSeen';
  return screen.server.webpush ? null : 'workerCannotSend';
}

export function deliveryLine(status: DeliveryStatus, error: string | null): { text: string; tone: 'wait' | 'ok' | 'bad' } {
  if (status === 'pending' || status === 'sending') return { text: copy.status.waiting, tone: 'wait' };
  if (status === 'sent') return { text: copy.status.sent, tone: 'ok' };
  if (status === 'failed') return { text: copy.status.failed(error ?? 'unknown'), tone: 'bad' };
  return { text: status === 'gone' ? copy.status.gone : copy.status.unknown, tone: 'bad' };
}

export function lastSentLabel(lastSuccessAt: string | null, now: Date, timeZone: string): string {
  if (lastSuccessAt === null) return copy.neverSent;
  const at = new Date(lastSuccessAt);
  const day = localDate(at, timeZone);
  const today = localDate(now, timeZone);
  const name =
    day === today
      ? messages.today.whenToday
      : day === addDays(today, -1)
        ? copy.yesterday
        : new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
  return copy.lastSent(`${name}, ${clock(localTime(at, timeZone))}`);
}

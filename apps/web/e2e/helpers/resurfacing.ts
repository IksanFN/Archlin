import { createECDH, randomBytes } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { addDays, localDate } from '@archlin/platform/contracts';
import { createPage, createSpace } from './knowledge';
import { serverNow } from './totp';

// The owner's date on the server's controllable clock; setup takes the browser zone, which the config fixes to Jakarta.
export async function serverDay(request: APIRequestContext, offsetDays = 0): Promise<string> {
  return addDays(localDate(await serverNow(request), 'Asia/Jakarta'), offsetDays);
}

// Jakarta has no daylight saving, so a wall time is a fixed offset.
export const jakartaTime = (day: string, time: string): Date => new Date(`${day}T${time}:00+07:00`);

// Catatan Kerja sets no review of its own, so only the schedules a spec adds are due.
export async function createNotes(page: Page, titles: readonly string[]): Promise<{ entityId: string; url: string }[]> {
  const { slug } = await createSpace(page, 'Kerja');
  const notes: { entityId: string; url: string }[] = [];
  for (const title of titles) notes.push(await createPage(page, { space: slug, type: 'Catatan Kerja', title }));
  return notes;
}

// The push service cannot run here and headless Chromium reports notifications as denied, so both are stood in for.
export async function standInForPush(page: Page, endpoint: string): Promise<void> {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  await page.addInitScript(
    ({ endpoint: url, p256dh, auth }) => {
      const decode = (value: string) =>
        Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0)).buffer;
      let current: unknown = null;
      Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
      Notification.requestPermission = () => Promise.resolve('granted');
      PushManager.prototype.getSubscription = () => Promise.resolve(current as PushSubscription | null);
      PushManager.prototype.subscribe = (options) => {
        current = {
          endpoint: url,
          options: { applicationServerKey: options?.applicationServerKey, userVisibleOnly: true },
          getKey: (name: string) => decode(name === 'p256dh' ? p256dh : auth),
          unsubscribe: () => {
            current = null;
            return Promise.resolve(true);
          },
        };
        return Promise.resolve(current as PushSubscription);
      };
    },
    { endpoint, p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  );
}

// Where service workers are blocked, `ready` never settles, so the registration push goes through is stood in for too.
export async function standInForBlockedWorker(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const registration = { pushManager: Object.create(PushManager.prototype) as PushManager };
    Object.defineProperty(ServiceWorkerContainer.prototype, 'ready', {
      configurable: true,
      get: () => Promise.resolve(registration),
    });
    ServiceWorkerContainer.prototype.getRegistration = () => Promise.resolve(registration as ServiceWorkerRegistration);
  });
}

// One pass of what the worker does: report its channels, decide what is due, send it.
export async function runNotificationWorker(request: APIRequestContext): Promise<void> {
  const response = await request.post('/__test/notifications/run');
  if (!response.ok()) throw new Error(`/__test/notifications/run answered ${response.status()}`);
}

export interface SentNotification {
  targetId: string;
  title: string;
  body: string;
  url: string;
}

export async function sentNotifications(request: APIRequestContext): Promise<SentNotification[]> {
  return (await (await request.get('/__test/notifications/sent')).json()) as SentNotification[];
}

// The recorder lives in the server process and outlasts resetAccount.
export async function forgetSentNotifications(request: APIRequestContext): Promise<void> {
  await request.post('/__test/notifications/sent');
}

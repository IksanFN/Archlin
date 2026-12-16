import { messages } from '../i18n/id';

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export const NOTIFICATION_ICON = '/icons/icon-192.png';

const LIMITS: Readonly<Record<keyof PushPayload, number>> = { title: 80, body: 200, url: 200, tag: 64 };

const fallback = (): PushPayload => ({
  title: messages.notifications.fallbackTitle,
  body: messages.notifications.fallbackBody,
  url: '/',
  tag: 'archlin',
});

// Characters, not UTF-16 units: that is how the server bounds what it sends.
const fits = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value !== '' && [...value].length <= max;

// Anything malformed shows the fallback: Chrome requires a visible notification for every push.
export function parsePushPayload(data: string | null): PushPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data ?? '');
  } catch {
    return fallback();
  }
  if (typeof parsed !== 'object' || parsed === null) return fallback();
  const { title, body, url, tag } = parsed as Partial<Record<keyof PushPayload, unknown>>;
  if (!fits(title, LIMITS.title) || !fits(body, LIMITS.body) || !fits(url, LIMITS.url) || !fits(tag, LIMITS.tag)) {
    return fallback();
  }
  return { title, body, url, tag };
}

// A tap may only lead to a page of this app.
export function safeTargetUrl(url: string, origin: string): string {
  if (!url.startsWith('/') || url.startsWith('//') || url.includes('\\')) return '/';
  // The parser drops tabs and newlines, so the resolved origin is what decides.
  const target = new URL(url, origin);
  return target.origin === origin ? `${target.pathname}${target.search}${target.hash}` : '/';
}

// The part of `self.clients` a tap needs, so it can be exercised without a service worker.
export interface WindowClients {
  matchAll(options: { type: 'window'; includeUncontrolled?: boolean }): Promise<
    readonly { focus(): Promise<{ navigate(url: string): Promise<unknown> }> }[]
  >;
  openWindow(url: string): Promise<unknown>;
}

// A tap allows one focus or one new window, so no step may be tried that could fail: only controlled windows, the
// ones that can be navigated, are asked for.
export async function openTarget(clients: WindowClients, url: string): Promise<void> {
  const [client] = await clients.matchAll({ type: 'window' });
  if (client) await (await client.focus()).navigate(url);
  else await clients.openWindow(url);
}

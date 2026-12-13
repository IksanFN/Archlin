import { subscribePushFn, unsubscribePushFn } from '../server/functions/notifications';

export type PushSupport = 'supported' | 'unsupported' | 'denied';

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission === 'denied' ? 'denied' : 'supported';
}

export function urlBase64ToUint8Array(key: string): Uint8Array<ArrayBuffer> {
  const base64 = key.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(key.length / 4) * 4, '=');
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

const toBase64Url = (buffer: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

export function subscriptionKeys(subscription: PushSubscription): { endpoint: string; p256dh: string; auth: string } {
  const read = (name: PushEncryptionKeyName): string => {
    const key = subscription.getKey(name);
    if (!key) throw new Error(`The push subscription has no ${name} key`);
    return toBase64Url(key);
  };
  return { endpoint: subscription.endpoint, p256dh: read('p256dh'), auth: read('auth') };
}

function madeWith(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index]);
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() === 'unsupported') return null;
  // Not `ready`: that waits forever in a browser where the worker never registered.
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

const register = async (subscription: PushSubscription): Promise<void> => {
  await subscribePushFn({ data: subscriptionKeys(subscription) });
};

// Call from a click: browsers only show the permission prompt in response to one.
export async function enablePush(vapidPublicKey: string): Promise<'enabled' | 'denied' | 'unsupported'> {
  if (pushSupport() === 'unsupported') return 'unsupported';
  if ((await Notification.requestPermission()) !== 'granted') return 'denied';
  const key = urlBase64ToUint8Array(vapidPublicKey);
  const { pushManager } = await navigator.serviceWorker.ready;
  // A browser refuses a new key while a subscription made with the old one stands.
  const existing = await pushManager.getSubscription();
  if (existing && !madeWith(existing, key)) await existing.unsubscribe();
  await register(await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  return 'enabled';
}

export async function disablePush(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  // The server first: a failure then leaves the device as it was, still shown as enabled.
  await unsubscribePushFn({ data: { endpoint: subscription.endpoint } });
  await subscription.unsubscribe();
}

export async function currentEndpoint(): Promise<string | null> {
  return (await currentSubscription())?.endpoint ?? null;
}

// Run on every app start: a browser may have rotated its endpoint or keys since the last one.
export async function resyncPush(): Promise<void> {
  if (pushSupport() !== 'supported' || Notification.permission !== 'granted') return;
  const subscription = await currentSubscription();
  if (subscription) await register(subscription);
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribePushFn, unsubscribePushFn } from '../server/functions/notifications';
import { currentEndpoint, disablePush, enablePush, pushSupport, resyncPush, subscriptionKeys, urlBase64ToUint8Array } from './push-client';

// The real module pulls the server container in; only the calls matter here.
vi.mock('../server/functions/notifications', () => ({ subscribePushFn: vi.fn(), unsubscribePushFn: vi.fn() }));

const bytes = (length: number, first: number): Uint8Array => {
  const out = new Uint8Array(length).fill(first === 4 ? 0xfb : 0xee);
  out[0] = first;
  return out;
};

const VAPID = Buffer.from(bytes(65, 4)).toString('base64url');
const OTHER_VAPID = Buffer.from(bytes(65, 5)).toString('base64url');

function fakeSubscription(applicationServerKey: string, endpoint = 'https://fcm.googleapis.com/fcm/send/laptop') {
  const keys = { p256dh: bytes(65, 4), auth: bytes(16, 9) };
  return {
    endpoint,
    options: { applicationServerKey: urlBase64ToUint8Array(applicationServerKey).buffer },
    getKey: (name: 'p256dh' | 'auth') => keys[name].buffer,
    unsubscribe: vi.fn(async () => true),
  };
}

type FakeSubscription = ReturnType<typeof fakeSubscription>;

function browser(options: { permission?: NotificationPermission; answer?: NotificationPermission; existing?: FakeSubscription | null } = {}) {
  const { permission = 'granted', answer = permission, existing = null } = options;
  let current = existing;
  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
      current = fakeSubscription(Buffer.from(applicationServerKey).toString('base64url'), 'https://fcm.googleapis.com/fcm/send/new');
      return current;
    }),
  };
  const registration = { pushManager };
  const notification = { permission, requestPermission: vi.fn(async () => answer) };
  vi.stubGlobal('window', { PushManager: vi.fn(), Notification: notification });
  vi.stubGlobal('Notification', notification);
  vi.stubGlobal('navigator', {
    serviceWorker: { ready: Promise.resolve(registration), getRegistration: vi.fn(async () => registration) },
  });
  return { pushManager, notification };
}

beforeEach(() => {
  vi.mocked(subscribePushFn).mockReset();
  vi.mocked(unsubscribePushFn).mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('push keys', () => {
  it('decodes a base64url VAPID key into 65 bytes', () => {
    const decoded = urlBase64ToUint8Array(VAPID);
    expect(decoded).toEqual(bytes(65, 4));
    expect(decoded).toHaveLength(65);
  });

  it('reads endpoint and keys of a subscription as base64url', () => {
    const keys = subscriptionKeys(fakeSubscription(VAPID) as unknown as PushSubscription);
    expect(keys.endpoint).toBe('https://fcm.googleapis.com/fcm/send/laptop');
    expect(keys.p256dh).toBe(VAPID);
    expect(keys.p256dh).toHaveLength(87);
    expect(keys.auth).toHaveLength(22);
    expect(`${keys.p256dh}${keys.auth}`).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('pushSupport', () => {
  it('tells a browser without push from one that has refused it', () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('window', {});
    expect(pushSupport()).toBe('unsupported');
    browser({ permission: 'denied' });
    expect(pushSupport()).toBe('denied');
    browser({ permission: 'default' });
    expect(pushSupport()).toBe('supported');
  });
});

describe('enablePush', () => {
  it('subscribes nothing when permission is not given', async () => {
    const { pushManager } = browser({ permission: 'default', answer: 'default' });
    expect(await enablePush(VAPID)).toBe('denied');
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(subscribePushFn).not.toHaveBeenCalled();
  });

  it('subscribes and registers the device', async () => {
    const { pushManager } = browser({ permission: 'default', answer: 'granted' });
    expect(await enablePush(VAPID)).toBe('enabled');
    expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: bytes(65, 4) });
    expect(subscribePushFn).toHaveBeenCalledWith({
      data: expect.objectContaining({ endpoint: 'https://fcm.googleapis.com/fcm/send/new' }),
    });
  });

  // A browser refuses to subscribe with a new key while a subscription with the old one stands.
  it('replaces a subscription made with another server key', async () => {
    const old = fakeSubscription(OTHER_VAPID);
    browser({ existing: old });
    expect(await enablePush(VAPID)).toBe('enabled');
    expect(old.unsubscribe).toHaveBeenCalledOnce();
  });

  it('keeps a subscription made with the current server key', async () => {
    const current = fakeSubscription(VAPID);
    browser({ existing: current });
    await enablePush(VAPID);
    expect(current.unsubscribe).not.toHaveBeenCalled();
  });
});

describe('disablePush', () => {
  it('tells the server first, then drops the browser subscription', async () => {
    const current = fakeSubscription(VAPID);
    browser({ existing: current });
    await disablePush();
    expect(unsubscribePushFn).toHaveBeenCalledWith({ data: { endpoint: current.endpoint } });
    expect(current.unsubscribe).toHaveBeenCalledOnce();
    expect(vi.mocked(unsubscribePushFn).mock.invocationCallOrder[0]).toBeLessThan(
      current.unsubscribe.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('keeps the browser subscription when the server cannot be told', async () => {
    const current = fakeSubscription(VAPID);
    browser({ existing: current });
    vi.mocked(unsubscribePushFn).mockRejectedValueOnce(new Error('offline'));
    await expect(disablePush()).rejects.toThrow('offline');
    expect(current.unsubscribe).not.toHaveBeenCalled();
  });

  it('does nothing without a subscription', async () => {
    browser();
    await disablePush();
    expect(unsubscribePushFn).not.toHaveBeenCalled();
    expect(await currentEndpoint()).toBeNull();
  });
});

describe('resyncPush', () => {
  it('registers the subscription of a permitted device again', async () => {
    browser({ existing: fakeSubscription(VAPID) });
    await resyncPush();
    expect(subscribePushFn).toHaveBeenCalledOnce();
  });

  it('asks for nothing and sends nothing without permission or a subscription', async () => {
    const { notification } = browser({ permission: 'default', existing: fakeSubscription(VAPID) });
    await resyncPush();
    browser();
    await resyncPush();
    expect(notification.requestPermission).not.toHaveBeenCalled();
    expect(subscribePushFn).not.toHaveBeenCalled();
  });
});

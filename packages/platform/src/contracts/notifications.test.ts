import { createECDH, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  isAllowedPushEndpoint,
  isPushAuthSecret,
  isPushPublicKey,
  notificationSettingsInputSchema,
  pushDeviceIdInputSchema,
  pushEndpointInputSchema,
  pushSubscribeInputSchema,
  testStatusInputSchema,
} from './notifications';

describe('isAllowedPushEndpoint', () => {
  it('accepts the four push services', () => {
    for (const url of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/QGt',
      'https://wns2-par02p.notify.windows.com/w/?token=abc',
      'https://fcm.googleapis.com:443/fcm/send/abc',
    ])
      expect(isAllowedPushEndpoint(url), url).toBe(true);
  });

  it('refuses look-alike, non-https, userinfo and non-443 endpoints', () => {
    for (const url of [
      'https://fcm.googleapis.com.evil.id/x',
      'https://evilfcm.googleapis.com/x',
      'http://fcm.googleapis.com/x',
      'https://user@fcm.googleapis.com/x',
      'https://:secret@fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://notify.windows.com/x',
      'https://fcm.googleapis.com./x',
      ' https://fcm.googleapis.com/x',
      'bukan url',
      '',
    ])
      expect(isAllowedPushEndpoint(url), url).toBe(false);
  });
});

describe('push subscription keys', () => {
  it('accepts a real P-256 key and a 16-byte secret and rejects other shapes', () => {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const uncompressed = ecdh.getPublicKey().toString('base64url');
    expect(isPushPublicKey(uncompressed)).toBe(true);
    expect(isPushPublicKey(ecdh.getPublicKey(null, 'compressed').toString('base64url'))).toBe(false);
    // Right length, wrong leading byte: not an uncompressed point.
    expect(isPushPublicKey(Buffer.concat([Buffer.from([2]), randomBytes(64)]).toString('base64url'))).toBe(false);
    expect(isPushPublicKey(`${uncompressed.slice(0, -1)}=`)).toBe(false);
    expect(isPushAuthSecret(randomBytes(16).toString('base64url'))).toBe(true);
    expect(isPushAuthSecret(randomBytes(15).toString('base64url'))).toBe(false);
    expect(isPushAuthSecret(randomBytes(16).toString('base64'))).toBe(false);
  });
});

const point = (): string => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return ecdh.getPublicKey().toString('base64url');
};
const secret = (): string => randomBytes(16).toString('base64url');

const SETTINGS = {
  digestTime: '07:30',
  quietStart: '22:00',
  quietEnd: '07:00',
  skipWeekends: false,
  channels: ['webpush', 'email'],
  emailTo: 'pemilik@example.com',
} as const;

describe('notification input schemas', () => {
  it('accepts a real subscription and complete settings', () => {
    const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: point(), auth: secret() };
    expect(pushSubscribeInputSchema.parse(subscription)).toEqual(subscription);
    expect(notificationSettingsInputSchema.parse(SETTINGS)).toEqual(SETTINGS);
    expect(notificationSettingsInputSchema.parse({ ...SETTINGS, channels: [], emailTo: null }).channels).toEqual([]);
  });

  it('rejects malformed keys, CR/LF in the address and impossible times', () => {
    const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: point(), auth: secret() };
    for (const input of [
      { ...subscription, p256dh: point().slice(0, 86) },
      { ...subscription, auth: `${secret()}a` },
      { ...subscription, endpoint: 'https://evil.id/x' },
      { ...subscription, endpoint: `https://fcm.googleapis.com/${'a'.repeat(2048)}` },
      { ...subscription, extra: 1 },
    ])
      expect(pushSubscribeInputSchema.safeParse(input).success).toBe(false);
    for (const input of [
      { ...SETTINGS, emailTo: 'a@x.id\r\nBcc: b@x.id' },
      { ...SETTINGS, emailTo: 'bukan alamat' },
      { ...SETTINGS, digestTime: '24:00' },
      { ...SETTINGS, quietStart: '7:00' },
      { ...SETTINGS, quietEnd: '07:00:00' },
      { ...SETTINGS, channels: ['email'], emailTo: null },
      { ...SETTINGS, channels: ['webpush', 'webpush'] },
      { ...SETTINGS, channels: ['sms'] },
      { ...SETTINGS, timezone: 'Asia/Tokyo' },
    ])
      expect(notificationSettingsInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
  });

  it('names the address as the field missing when email is chosen', () => {
    const result = notificationSettingsInputSchema.safeParse({ ...SETTINGS, emailTo: null });
    expect(result.error?.issues).toMatchObject([{ path: ['emailTo'], message: 'email_required' }]);
  });

  it('accepts only a test item key for a test status', () => {
    expect(testStatusInputSchema.safeParse({ itemKey: 'test:00000000-0000-7000-8000-000000000001' }).success).toBe(true);
    expect(testStatusInputSchema.safeParse({ itemKey: 'digest:2026-12-11' }).success).toBe(false);
    expect(pushDeviceIdInputSchema.safeParse({ deviceId: 'x' }).success).toBe(false);
    expect(pushEndpointInputSchema.safeParse({ endpoint: 'a'.repeat(2049) }).success).toBe(false);
  });
});

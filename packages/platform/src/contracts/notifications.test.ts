import { createECDH, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isAllowedPushEndpoint, isPushAuthSecret, isPushPublicKey } from './notifications';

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

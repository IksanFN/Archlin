import { deliveryChannelContract } from '@archlin/testing/contracts';
import { createECDH, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import webpush, { WebPushError } from 'web-push';
import type { DeliveryMessage, DeliveryTarget } from './channel';
import { createWebPushChannel, webPushTopic } from './web-push-channel';
import type { WebPushConfig, WebPushSend } from './web-push-channel';

const keys = (): { publicKey: string; privateKey: string } => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: ecdh.getPrivateKey().toString('base64url') };
};

const vapid = keys();
const config: WebPushConfig = { ...vapid, subject: 'mailto:archlin@localhost', proxy: 'http://egress:3128', timeoutMs: 10_000 };
const target = {
  channel: 'webpush',
  id: '00000000-0000-7000-8000-000000000001',
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  p256dh: keys().publicKey,
  auth: randomBytes(16).toString('base64url'),
} satisfies DeliveryTarget;
const message: DeliveryMessage = {
  title: 'Hari ini',
  body: '2 wajib dibaca',
  url: '/',
  tag: 'digest:2026-12-11',
  itemKey: 'digest:2026-12-11',
  ttlSeconds: 43_200,
};

const statusError = (statusCode: number): WebPushError =>
  new WebPushError('Received unexpected response code', statusCode, {}, '', target.endpoint);

const failingWith = (error: unknown): WebPushSend => () => Promise.reject(error);

const accepting: WebPushSend = () => Promise.resolve({ statusCode: 201 });

describe('createWebPushChannel', () => {
  it('maps 201 to sent, 404 and 410 to gone, and other statuses to their codes', async () => {
    expect(await createWebPushChannel(config, accepting).deliver(target, message)).toEqual({ status: 'sent' });

    for (const [statusCode, expected] of [
      [404, { status: 'gone' }],
      [410, { status: 'gone' }],
      [413, { status: 'failed', error: 'payload_too_large' }],
      [429, { status: 'failed', error: 'rate_limited' }],
      [401, { status: 'failed', error: 'auth_failed' }],
      [403, { status: 'failed', error: 'auth_failed' }],
      [400, { status: 'failed', error: 'rejected' }],
      [301, { status: 'failed', error: 'rejected' }],
      [503, { status: 'failed', error: 'server_error' }],
    ] as const) {
      const channel = createWebPushChannel(config, failingWith(statusError(statusCode)));
      expect(await channel.deliver(target, message), String(statusCode)).toEqual(expected);
    }
  });

  it('maps a timeout to timeout and a reset to network', async () => {
    for (const error of [
      new Error('Socket timeout'),
      Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
      Object.assign(new Error('timed out'), { code: 'ESOCKETTIMEDOUT' }),
    ]) {
      const channel = createWebPushChannel(config, failingWith(error));
      expect(await channel.deliver(target, message)).toEqual({ status: 'failed', error: 'timeout' });
    }
    const reset = createWebPushChannel(config, failingWith(Object.assign(new Error('reset'), { code: 'ECONNRESET' })));
    expect(await reset.deliver(target, message)).toEqual({ status: 'failed', error: 'network' });
  });

  it('never calls send for an endpoint outside the allowlist', async () => {
    let calls = 0;
    const channel = createWebPushChannel(config, (...args) => {
      calls += 1;
      return accepting(...args);
    });
    const result = await channel.deliver({ ...target, endpoint: 'https://fcm.googleapis.com.evil.id/x' }, message);
    expect(result).toEqual({ status: 'failed', error: 'endpoint_not_allowed' });
    expect(calls).toBe(0);
  });

  it('sends to the normalised endpoint, so both URL parsers see the same host', async () => {
    const seen: string[] = [];
    const channel = createWebPushChannel(config, (subscription, ...rest) => {
      seen.push(subscription.endpoint);
      return accepting(subscription, ...rest);
    });
    await channel.deliver({ ...target, endpoint: 'https://fcm.googleapis.com\\@evil.id/x' }, message);
    expect(seen).toEqual(['https://fcm.googleapis.com/@evil.id/x']);
  });

  it('sends with TTL, normal urgency, a topic from the item key, and the proxy', async () => {
    const calls: Parameters<WebPushSend>[] = [];
    const channel = createWebPushChannel(config, (...args) => {
      calls.push(args);
      return accepting(...args);
    });
    await channel.deliver(target, message);

    const [subscription, payload, options] = calls[0] ?? [];
    expect(subscription).toEqual({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } });
    expect(JSON.parse(payload ?? '')).toEqual({ title: 'Hari ini', body: '2 wajib dibaca', url: '/', tag: 'digest:2026-12-11' });
    expect(options).toEqual({
      vapidDetails: { subject: config.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      TTL: 43_200,
      urgency: 'normal',
      topic: webPushTopic('digest:2026-12-11'),
      timeout: 10_000,
      proxy: 'http://egress:3128',
    });
    expect(webPushTopic('digest:2026-12-11')).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(webPushTopic('digest:2026-12-12')).not.toBe(webPushTopic('digest:2026-12-11'));
  });

  it('leaves the proxy out when there is none', async () => {
    let options: object = {};
    const channel = createWebPushChannel({ ...config, proxy: null }, (subscription, payload, sent) => {
      options = sent;
      return accepting(subscription, payload, sent);
    });
    await channel.deliver(target, message);
    expect(options).not.toHaveProperty('proxy');
  });

  it('answers channel_unavailable for a target of another channel', async () => {
    const result = await createWebPushChannel(config, accepting).deliver({ channel: 'email', id: 'email', to: 'a@x.id' }, message);
    expect(result).toEqual({ status: 'failed', error: 'channel_unavailable' });
  });

  it('the real library builds an aes128gcm request with a vapid authorization header', () => {
    const details = webpush.generateRequestDetails(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
      'isi',
      {
        vapidDetails: { subject: config.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        TTL: 300,
        urgency: 'normal',
        topic: webPushTopic('test:1'),
        timeout: 10_000,
      },
    );
    expect(details.headers['Content-Encoding']).toBe('aes128gcm');
    expect(details.headers['Authorization']).toMatch(/^vapid t=/);
    expect(details.headers['Topic']).toBe(webPushTopic('test:1'));
  });
});

deliveryChannelContract('webpush', async () => {
  let failure: Error | null = null;
  const channel = createWebPushChannel(config, (...args) => {
    const error = failure;
    failure = null;
    return error === null ? accepting(...args) : Promise.reject(error);
  });
  return {
    channel,
    target,
    failNext(cause) {
      failure = {
        timeout: new Error('Socket timeout'),
        network: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
        gone: statusError(410),
        rejected: statusError(400),
      }[cause];
    },
  };
});

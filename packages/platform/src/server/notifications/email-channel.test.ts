import { deliveryChannelContract } from '@archlin/testing/contracts';
import { createInMemoryDeliveryChannel } from '@archlin/testing/fakes';
import { describe, expect, it } from 'vitest';
import type { DeliveryMessage, DeliveryTarget } from './channel';
import { createEmailChannel, smtpTransportOptions } from './email-channel';
import type { MailTransport, SmtpConfig } from './email-channel';

const config: SmtpConfig = {
  host: 'smtp.example.com',
  port: 465,
  secure: true,
  user: 'archlin',
  pass: 'rahasia',
  from: 'archlin@example.com',
  publicOrigin: 'https://archlin.example',
  proxy: 'http://egress:3128',
};
const target = { channel: 'email', id: 'email', to: 'pemilik@example.com' } satisfies DeliveryTarget;
const message: DeliveryMessage = {
  title: 'Hari ini',
  body: '2 wajib dibaca · 3 review',
  url: '/',
  tag: 'digest:2026-12-11',
  itemKey: 'digest:2026-12-11',
  ttlSeconds: 43_200,
};

const smtpError = (fields: { code?: string; originalCode?: string; responseCode?: number }): Error =>
  Object.assign(new Error('smtp failed'), fields);

const failingWith = (error: unknown): MailTransport => ({ sendMail: () => Promise.reject(error) });

describe('createEmailChannel', () => {
  it('sends a text mail with the counts and an absolute link and never the item key', async () => {
    const mails: unknown[] = [];
    const channel = createEmailChannel(config, {
      sendMail: (mail) => {
        mails.push(mail);
        return Promise.resolve();
      },
    });
    expect(await channel.deliver(target, message)).toEqual({ status: 'sent' });
    expect(mails).toEqual([
      {
        from: 'archlin@example.com',
        to: 'pemilik@example.com',
        subject: 'Hari ini',
        text: '2 wajib dibaca · 3 review\n\nBuka: https://archlin.example/',
      },
    ]);
    expect(JSON.stringify(mails)).not.toContain('digest:');
  });

  it('maps EAUTH, timeouts, connection errors and SMTP 4xx and 5xx replies to their codes', async () => {
    for (const [fields, error] of [
      [{ code: 'EAUTH', responseCode: 535 }, 'auth_failed'],
      [{ code: 'ETIMEDOUT' }, 'timeout'],
      [{ code: 'EENVELOPE', responseCode: 450 }, 'rejected'],
      [{ code: 'EMESSAGE', responseCode: 451 }, 'server_error'],
      [{ code: 'EMESSAGE', responseCode: 554 }, 'rejected'],
      // The server answered, so nothing is in doubt even though the code says the connection closed.
      [{ code: 'ECONNECTION', responseCode: 421 }, 'server_error'],
      [{ code: 'EDNS' }, 'network'],
      [{ code: 'ECONNREFUSED' }, 'network'],
      [{ code: 'ETLS' }, 'network'],
      [{ code: 'EPROXY' }, 'network'],
      [{ code: 'ESOCKET', originalCode: 'ECONNREFUSED' }, 'network'],
      // Lost without a reply: the message may already have been accepted.
      [{ code: 'ECONNECTION' }, 'connection_lost'],
      [{ code: 'ESOCKET', originalCode: 'ECONNRESET' }, 'connection_lost'],
      [{}, 'network'],
    ] as const) {
      const channel = createEmailChannel(config, failingWith(smtpError(fields)));
      expect(await channel.deliver(target, message), JSON.stringify(fields)).toEqual({ status: 'failed', error });
    }
    const nonError = createEmailChannel(config, failingWith('teks'));
    expect(await nonError.deliver(target, message)).toEqual({ status: 'failed', error: 'network' });
  });

  it('refuses a target address with CR or LF without sending', async () => {
    let calls = 0;
    const channel = createEmailChannel(config, {
      sendMail: () => {
        calls += 1;
        return Promise.resolve();
      },
    });
    for (const to of ['a@x.id\r\nBcc: b@x.id', 'a@x.id\n', 'a@x.id\r']) {
      expect(await channel.deliver({ ...target, to }, message)).toEqual({ status: 'failed', error: 'rejected' });
    }
    expect(calls).toBe(0);
  });

  it('answers channel_unavailable for a target of another channel', async () => {
    const channel = createEmailChannel(config, failingWith(new Error('unused')));
    const result = await channel.deliver(
      { channel: 'webpush', id: 'x', endpoint: 'https://fcm.googleapis.com/x', p256dh: 'p', auth: 'a' },
      message,
    );
    expect(result).toEqual({ status: 'failed', error: 'channel_unavailable' });
  });

  it('builds bounded SMTP options and demands TLS before sending a password', () => {
    expect(smtpTransportOptions(config)).toEqual({
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      requireTLS: false,
      auth: { user: 'archlin', pass: 'rahasia' },
      proxy: 'http://egress:3128',
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    expect(smtpTransportOptions({ ...config, secure: false, port: 587 })).toMatchObject({ secure: false, requireTLS: true });
    const open = smtpTransportOptions({ ...config, secure: false, user: null, pass: null, proxy: null });
    expect(open).toMatchObject({ requireTLS: false });
    expect(open).not.toHaveProperty('auth');
    expect(open).not.toHaveProperty('proxy');
  });
});

deliveryChannelContract('email', async () => {
  let failure: Error | null = null;
  const channel = createEmailChannel(config, {
    sendMail: () => {
      const error = failure;
      failure = null;
      return error === null ? Promise.resolve() : Promise.reject(error);
    },
  });
  return {
    channel,
    target,
    failNext(cause) {
      failure = {
        timeout: smtpError({ code: 'ETIMEDOUT' }),
        network: smtpError({ code: 'ECONNECTION' }),
        gone: smtpError({ code: 'EENVELOPE', responseCode: 550 }),
        rejected: smtpError({ code: 'EMESSAGE', responseCode: 554 }),
      }[cause];
    },
  };
});

deliveryChannelContract('in-memory', async () => {
  const channel = createInMemoryDeliveryChannel('email');
  return {
    channel,
    target,
    failNext(cause) {
      channel.script(cause === 'gone' ? { status: 'gone' } : { status: 'failed', error: cause });
    },
  };
});

describe('createInMemoryDeliveryChannel', () => {
  it('records what it was handed and answers the scripted results before sent', async () => {
    const channel = createInMemoryDeliveryChannel('webpush');
    channel.script({ status: 'failed', error: 'timeout' }, { status: 'gone' });
    expect(await channel.deliver(target, message)).toEqual({ status: 'failed', error: 'timeout' });
    expect(await channel.deliver(target, message)).toEqual({ status: 'gone' });
    expect(await channel.deliver(target, message)).toEqual({ status: 'sent' });
    expect(channel.id).toBe('webpush');
    expect(channel.sent).toEqual([
      { target, message },
      { target, message },
      { target, message },
    ]);
  });
});

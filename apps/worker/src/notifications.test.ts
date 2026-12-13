import { createLogger } from '@archlin/platform/server';
import type { DeliveryMessage } from '@archlin/platform/server';
import { createMemoryDestination } from '@archlin/testing/logging';
import { createECDH, randomBytes } from 'node:crypto';
import { connect, createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAllowList } from './egress/allowlist';
import { createEgressProxy } from './egress-proxy';
import { createDeliveryChannels } from './notifications';

const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
const webPush = {
  publicKey: ecdh.getPublicKey().toString('base64url'),
  privateKey: ecdh.getPrivateKey().toString('base64url'),
  subject: 'mailto:pemilik@example.com',
};
const smtp = { host: 'smtp.example.com', port: 587, secure: false, user: null, pass: null, from: 'archlin@example.com' };
const none = { webPush: null, smtp: null, publicOrigin: null, egressProxy: null };
const message: DeliveryMessage = {
  title: 'Tes',
  body: '2 review',
  url: '/',
  tag: 'test:1',
  itemKey: 'test:1',
  ttlSeconds: 300,
};

const servers: Server[] = [];
const sockets: Socket[] = [];

const listen = async (server: Server): Promise<number> => {
  servers.push(server);
  server.on('connection', (socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

// Just enough SMTP to accept one message.
function fakeSmtp(received: string[]): Server {
  return createServer((socket) => {
    let data: string | null = null;
    socket.write('220 fake ESMTP\r\n');
    socket.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      if (data !== null) {
        data += text;
        if (!data.endsWith('\r\n.\r\n')) return;
        received.push(data);
        data = null;
        socket.write('250 queued\r\n');
        return;
      }
      if (text.startsWith('DATA')) {
        data = '';
        socket.write('354 go on\r\n');
      } else if (text.startsWith('QUIT')) socket.end('221 bye\r\n');
      else socket.write('250 ok\r\n');
    });
  });
}

// A local egress proxy whose tunnels end at `upstream` instead of the public host.
async function egressTo(upstream: Server) {
  const upstreamPort = await listen(upstream);
  const connects: number[] = [];
  const port = await listen(
    createEgressProxy({
      allow: parseAllowList('fcm.googleapis.com,smtp.example.com', '443,587'),
      lookup: () => Promise.resolve([{ address: '142.250.4.95', family: 4 }]),
      connect: (targetPort) => {
        connects.push(targetPort);
        return connect(upstreamPort, '127.0.0.1');
      },
      logger: createLogger({ level: 'error', service: 'egress-test', destination: createMemoryDestination() }),
    }),
  );
  return { url: `http://127.0.0.1:${port}`, connects };
}

describe('createDeliveryChannels', () => {
  it('builds only the channels the environment configures', () => {
    expect([...createDeliveryChannels(none).keys()]).toEqual([]);
    expect([...createDeliveryChannels({ ...none, webPush }).keys()]).toEqual(['webpush']);
    expect([...createDeliveryChannels({ ...none, smtp }).keys()]).toEqual([]);
    expect([...createDeliveryChannels({ ...none, webPush, smtp, publicOrigin: 'https://archlin.example' }).keys()]).toEqual([
      'webpush',
      'email',
    ]);
  });

  it('sends web push through the egress proxy', async () => {
    // The upstream hangs up instead of speaking TLS, which is enough to see where the request went.
    const proxy = await egressTo(createServer((socket) => socket.end()));
    const channel = createDeliveryChannels({ ...none, webPush, egressProxy: proxy.url }).get('webpush');
    const result = await channel?.deliver(
      {
        channel: 'webpush',
        id: 'a',
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        p256dh: webPush.publicKey,
        auth: randomBytes(16).toString('base64url'),
      },
      message,
    );
    expect(proxy.connects).toEqual([443]);
    expect(result).toEqual({ status: 'failed', error: 'network' });
  });

  it('sends email through the egress proxy', async () => {
    const received: string[] = [];
    const proxy = await egressTo(fakeSmtp(received));
    const env = { ...none, smtp, publicOrigin: 'https://archlin.example', egressProxy: proxy.url };
    const result = await createDeliveryChannels(env).get('email')?.deliver({ channel: 'email', id: 'email', to: 'a@example.com' }, message);
    expect(result).toEqual({ status: 'sent' });
    expect(proxy.connects).toEqual([587]);
    expect(received[0]).toContain('Subject: Tes');
    expect(received[0]).toContain('Buka: https://archlin.example/');
  });
});

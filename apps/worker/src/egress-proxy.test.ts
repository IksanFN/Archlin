import { createLogger } from '@archlin/platform/server';
import { createMemoryDestination } from '@archlin/testing/logging';
import { connect, createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAllowList } from './egress/allowlist';
import { createEgressProxy } from './egress-proxy';
import type { EgressProxyDeps } from './egress-proxy';

const PUBLIC_ADDRESS = '142.250.4.95';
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

// The proxy under test, with DNS and the outbound connection faked: tunnels end at a local echo server.
async function startProxy(overrides: Partial<EgressProxyDeps> = {}) {
  const echoPort = await listen(createServer((socket) => socket.pipe(socket)));
  const destination = createMemoryDestination();
  const connects: [number, string][] = [];
  const port = await listen(
    createEgressProxy({
      allow: parseAllowList('fcm.googleapis.com,.notify.windows.com', '443'),
      lookup: () => Promise.resolve([{ address: PUBLIC_ADDRESS, family: 4 }]),
      connect: (targetPort, address) => {
        connects.push([targetPort, address]);
        return connect(echoPort, '127.0.0.1');
      },
      logger: createLogger({ level: 'debug', service: 'egress-test', destination }),
      ...overrides,
    }),
  );
  return { port, connects, destination };
}

// Sends one request and returns the status line plus the socket, still open for tunnelled bytes.
async function request(port: number, head: string): Promise<{ status: string; socket: Socket; read: () => Promise<string> }> {
  const socket = connect(port, '127.0.0.1');
  sockets.push(socket);
  const read = (): Promise<string> =>
    new Promise((resolve, reject) => {
      socket.once('data', (chunk: Buffer) => resolve(chunk.toString()));
      socket.once('error', reject);
      socket.once('end', () => resolve(''));
    });
  socket.write(head);
  const reply = await read();
  return { status: reply.split('\r\n')[0] ?? '', socket, read };
}

const connectTo = (port: number, authority: string) => request(port, `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);

describe('egress proxy', () => {
  it('tunnels CONNECT to an allowed host and port', async () => {
    const proxy = await startProxy();
    const { status, socket, read } = await connectTo(proxy.port, 'fcm.googleapis.com:443');
    expect(status).toBe('HTTP/1.1 200 Connection Established');
    socket.write('ping');
    expect(await read()).toBe('ping');
    expect(proxy.connects).toEqual([[443, PUBLIC_ADDRESS]]);
  });

  it('connects to the public address when the name also resolves to a private one', async () => {
    const proxy = await startProxy({
      lookup: () =>
        Promise.resolve([
          { address: '10.0.0.5', family: 4 },
          { address: PUBLIC_ADDRESS, family: 4 },
        ]),
    });
    await connectTo(proxy.port, 'fcm.googleapis.com:443');
    expect(proxy.connects).toEqual([[443, PUBLIC_ADDRESS]]);
  });

  it('answers 403 for a host or port outside the allowlist and for a private address', async () => {
    const proxy = await startProxy();
    for (const authority of ['evil.id:443', 'fcm.googleapis.com:80', 'junk']) {
      expect((await connectTo(proxy.port, authority)).status, authority).toBe('HTTP/1.1 403 Forbidden');
    }
    const rebound = await startProxy({ lookup: () => Promise.resolve([{ address: '127.0.0.1', family: 4 }]) });
    expect((await connectTo(rebound.port, 'fcm.googleapis.com:443')).status).toBe('HTTP/1.1 403 Forbidden');
    expect([...proxy.connects, ...rebound.connects]).toEqual([]);
  });

  it('answers 502 when the name does not resolve or the connection fails', async () => {
    const unresolved = await startProxy({ lookup: () => Promise.reject(new Error('ENOTFOUND')) });
    expect((await connectTo(unresolved.port, 'fcm.googleapis.com:443')).status).toBe('HTTP/1.1 502 Bad Gateway');
    const closed = createServer();
    const closedPort = await listen(closed);
    await new Promise((resolve) => closed.close(resolve));
    servers.splice(servers.indexOf(closed), 1);
    const refused = await startProxy({ connect: () => connect(closedPort, '127.0.0.1') });
    expect((await connectTo(refused.port, 'fcm.googleapis.com:443')).status).toBe('HTTP/1.1 502 Bad Gateway');
  });

  it('answers 405 to a plain GET', async () => {
    const proxy = await startProxy();
    const { status } = await request(proxy.port, 'GET http://fcm.googleapis.com/ HTTP/1.1\r\nHost: fcm.googleapis.com\r\n\r\n');
    expect(status).toBe('HTTP/1.1 405 Method Not Allowed');
  });

  it('logs the outcome and port, never the host', async () => {
    const proxy = await startProxy();
    await connectTo(proxy.port, 'fcm.googleapis.com:443');
    await connectTo(proxy.port, 'sentinel.example:443');
    const logs = proxy.destination.text();
    expect(logs).not.toContain('sentinel.example');
    expect(logs).not.toContain('fcm.googleapis.com');
    expect(logs).toContain('"outcome":"established","port":443');
    expect(logs).toContain('"outcome":"refused","port":443');
  });
});

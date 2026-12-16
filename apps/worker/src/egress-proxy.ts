// The one way out for notifications: an HTTP CONNECT tunnel to the push services and the SMTP host, nothing else.
import type { Logger } from '@archlin/kernel';
import { createLogger } from '@archlin/platform/server';
import { lookup } from 'node:dns/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { isAllowedTarget, isPublicAddress, parseAllowList, parseConnectTarget } from './egress/allowlist';
import type { EgressAllowList } from './egress/allowlist';

const IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_PORTS = '443,465,587';
const DEFAULT_LISTEN_PORT = 3128;

export interface EgressProxyDeps {
  allow: EgressAllowList;
  lookup(host: string): Promise<{ address: string; family: 4 | 6 }[]>;
  connect(port: number, address: string): Socket;
  logger: Logger;
}

const STATUS = { 403: 'Forbidden', 502: 'Bad Gateway' } as const;

export function createEgressProxy(deps: EgressProxyDeps): Server {
  const { allow, logger } = deps;

  async function tunnel(authority: string, client: Duplex & { setTimeout?: Socket['setTimeout'] }, head: Buffer): Promise<void> {
    // The server hands the socket over bare: without a listener a reset would end the process.
    client.on('error', () => client.destroy());
    client.setTimeout?.(IDLE_TIMEOUT_MS, () => client.destroy());

    const target = parseConnectTarget(authority);
    // Outcome and port only: the host of an SMTP server says where the owner keeps their mail.
    const log = (outcome: string) => logger.info({ outcome, port: target?.port ?? null }, 'egress tunnel');
    const refuse = (status: keyof typeof STATUS, outcome: string) => {
      log(outcome);
      client.end(`HTTP/1.1 ${status} ${STATUS[status]}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    };

    if (!target || !isAllowedTarget(target, allow)) return refuse(403, 'refused');
    let addresses: { address: string }[];
    try {
      addresses = await deps.lookup(target.host);
    } catch {
      return refuse(502, 'dns_failed');
    }
    // The address checked is the address dialled, so a second DNS answer cannot redirect the tunnel.
    const address = addresses.find((candidate) => isPublicAddress(candidate.address))?.address;
    if (address === undefined) return refuse(403, 'private_address');
    if (client.destroyed) return;

    const upstream = deps.connect(target.port, address);
    let established = false;
    upstream.setTimeout(IDLE_TIMEOUT_MS, () => upstream.destroy(new Error('idle')));
    upstream.on('error', () => {
      if (!established) refuse(502, 'connect_failed');
      else client.destroy();
    });
    upstream.once('connect', () => {
      established = true;
      log('established');
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    client.on('close', () => upstream.destroy());
    // end, not destroy: bytes already on their way to the client still have to arrive.
    upstream.on('close', () => {
      if (established) client.end();
    });
  }

  const server = createServer((_request, response) => {
    response.writeHead(405, { 'Content-Length': '0', Connection: 'close' }).end();
  });
  server.on('connect', (request, client, head) => {
    void tunnel(request.url ?? '', client, head);
  });
  return server;
}

function main(): void {
  const logger = createLogger({ level: process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info', service: 'egress' });
  const allow = parseAllowList(process.env.EGRESS_ALLOW_HOSTS ?? '', process.env.EGRESS_ALLOW_PORTS || DEFAULT_PORTS);
  const port = Number(process.env.EGRESS_LISTEN_PORT || DEFAULT_LISTEN_PORT);
  const server = createEgressProxy({
    allow,
    lookup: async (host) => (await lookup(host, { all: true })) as { address: string; family: 4 | 6 }[],
    connect: (targetPort, address) => connect({ port: targetPort, host: address }),
    logger,
  });
  server.listen(port, () => logger.info({ port, hosts: allow.hosts.size + allow.suffixes.length }, 'egress proxy listening'));
  // As the container's first process it gets no default signal handling.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => process.exit(0));
}

if (import.meta.main) main();

import { BlockList, isIP } from 'node:net';

export interface EgressAllowList {
  hosts: ReadonlySet<string>;
  suffixes: readonly string[];
  ports: ReadonlySet<number>;
}

const listOf = (value: string): string[] =>
  value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');

const isPort = (value: string): boolean => /^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65_535;

// 'a,b,.notify.windows.com' and '443,465,587'. A leading dot means any name under it.
export function parseAllowList(hosts: string, ports: string): EgressAllowList {
  const names = listOf(hosts).map((entry) => entry.toLowerCase());
  const numbers = listOf(ports);
  if (!numbers.every(isPort)) throw new Error('The egress port list holds something that is not a port number');
  return {
    hosts: new Set(names.filter((name) => !name.startsWith('.'))),
    suffixes: names.filter((name) => name.startsWith('.')),
    ports: new Set(numbers.map(Number)),
  };
}

export function parseConnectTarget(authority: string): { host: string; port: number } | null {
  const match = /^(?:\[([0-9a-fA-F:.]+)\]|([A-Za-z0-9._-]+)):(\d+)$/.exec(authority);
  const host = match?.[1] ?? match?.[2];
  const port = match?.[3];
  if (host === undefined || port === undefined || !isPort(port)) return null;
  return { host: host.toLowerCase(), port: Number(port) };
}

export function isAllowedTarget(target: { host: string; port: number }, allow: EgressAllowList): boolean {
  const { host, port } = target;
  if (!allow.ports.has(port)) return false;
  return allow.hosts.has(host) || allow.suffixes.some((suffix) => host.length > suffix.length && host.endsWith(suffix));
}

// Everything that is not the public internet: an allowed name must not be a way into the local network.
const nonPublic = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  nonPublic.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  // Unspecified, loopback and the old IPv4-compatible form.
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  nonPublic.addSubnet(network, prefix, 'ipv6');
}

// IPv4-mapped IPv6 addresses are checked against the IPv4 rules by BlockList itself.
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  return family !== 0 && !nonPublic.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

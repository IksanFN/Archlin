import { describe, expect, it } from 'vitest';
import { isAllowedTarget, isPublicAddress, parseAllowList, parseConnectTarget } from './allowlist';

const allow = parseAllowList('fcm.googleapis.com, web.push.apple.com,.notify.windows.com,Smtp.Example.com,', '443,465,587');
const allowed = (host: string, port: number) => isAllowedTarget({ host, port }, allow);

describe('egress allow list', () => {
  it('allows exact push hosts, the windows suffix, the SMTP host and only the listed ports', () => {
    expect(allowed('fcm.googleapis.com', 443)).toBe(true);
    expect(allowed('wns2-par02p.notify.windows.com', 443)).toBe(true);
    expect(allowed('smtp.example.com', 587)).toBe(true);
    for (const host of ['evil.id', 'fcm.googleapis.com.evil.id', 'evilfcm.googleapis.com', 'notify.windows.com', ''])
      expect(allowed(host, 443), host).toBe(false);
    expect(allowed('fcm.googleapis.com', 80)).toBe(false);
    expect(allowed('smtp.example.com', 25)).toBe(false);
  });

  it('drops empty entries, such as an unset SMTP host', () => {
    expect([...parseAllowList('a.example,', '443,').hosts]).toEqual(['a.example']);
    expect([...parseAllowList('', '443').hosts]).toEqual([]);
  });

  it('refuses a port list that is not made of port numbers', () => {
    for (const ports of ['https', '0', '65536', '44 3']) expect(() => parseAllowList('a.example', ports), ports).toThrow(/port/i);
  });

  it('refuses private, loopback, link-local, CGNAT and mapped addresses', () => {
    for (const address of [
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '127.0.0.1',
      '169.254.1.1',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      'fd00::1',
      'fc00::1',
      'fe80::1',
      'ff02::1',
      '::ffff:10.0.0.1',
      '::ffff:127.0.0.1',
      '::10.0.0.1',
      '64:ff9b::a00:1',
      '2002:a00:1::1',
      'fcm.googleapis.com',
      '',
    ])
      expect(isPublicAddress(address), address).toBe(false);
    for (const address of ['142.250.4.95', '17.188.143.34', '2404:6800:4003:c00::5f', '::ffff:142.250.4.95'])
      expect(isPublicAddress(address), address).toBe(true);
  });

  it('parses host and port from a CONNECT authority and rejects junk', () => {
    expect(parseConnectTarget('FCM.googleapis.com:443')).toEqual({ host: 'fcm.googleapis.com', port: 443 });
    expect(parseConnectTarget('[2001:db8::1]:443')).toEqual({ host: '2001:db8::1', port: 443 });
    for (const authority of ['a:b', 'host', 'host:', ':443', 'host:0', 'host:65536', 'a b:443', 'user@host:443', 'http://host:443', ''])
      expect(parseConnectTarget(authority), authority).toBeNull();
  });
});

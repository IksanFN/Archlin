import { describe, expect, it } from 'vitest';
import { resolveClientIp } from './client-ip';

const CADDY = '10.89.0.5';

describe('resolveClientIp', () => {
  it('ignores X-Forwarded-For when the proxy is not trusted', () => {
    expect(resolveClientIp(CADDY, '198.51.100.7', false)).toBe(CADDY);
  });

  it('uses the last entry when the proxy is trusted', () => {
    expect(resolveClientIp(CADDY, '198.51.100.7', true)).toBe('198.51.100.7');
    expect(resolveClientIp(CADDY, '203.0.113.9, 198.51.100.7', true)).toBe('198.51.100.7');
    expect(resolveClientIp(CADDY, ' 198.51.100.7 ', true)).toBe('198.51.100.7');
    expect(resolveClientIp(CADDY, '2001:db8::1', true)).toBe('2001:db8::1');
  });

  it('falls back to the socket address when the last entry is missing or invalid', () => {
    expect(resolveClientIp(CADDY, null, true)).toBe(CADDY);
    expect(resolveClientIp(CADDY, '', true)).toBe(CADDY);
    expect(resolveClientIp(CADDY, 'not-an-ip', true)).toBe(CADDY);
    expect(resolveClientIp(CADDY, '198.51.100.7:4431', true)).toBe(CADDY);
    // A valid address left of an invalid last entry came from the client, so it is never used.
    expect(resolveClientIp(CADDY, '198.51.100.7, garbage', true)).toBe(CADDY);
  });

  it('returns null only when neither source has an address', () => {
    expect(resolveClientIp(null, null, true)).toBeNull();
    expect(resolveClientIp(null, 'garbage', true)).toBeNull();
    expect(resolveClientIp(null, '198.51.100.7', false)).toBeNull();
  });
});

export const DELIVERY_CHANNELS = ['webpush', 'email'] as const;
export type DeliveryChannelId = (typeof DELIVERY_CHANNELS)[number];

// The only hosts a subscription may point the server at (spec 13.4 K6).
export const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'] as const;
export const PUSH_HOST_SUFFIXES = ['.notify.windows.com'] as const;

export function isAllowedPushEndpoint(endpoint: string): boolean {
  // The parser forgives leading blanks and odd slashes; the stored value must not rely on that.
  if (!endpoint.startsWith('https://')) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '' || (url.port !== '' && url.port !== '443')) return false;
  const host = url.hostname;
  return (
    (PUSH_HOSTS as readonly string[]).includes(host) ||
    PUSH_HOST_SUFFIXES.some((suffix) => host.length > suffix.length && host.endsWith(suffix))
  );
}

const PUSH_PUBLIC_KEY = /^[A-Za-z0-9_-]{87}$/;
const PUSH_AUTH_SECRET = /^[A-Za-z0-9_-]{22}$/;

// atob, not Buffer: the browser validates with the same rule.
const firstByte = (base64url: string): number => atob(base64url.slice(0, 4).replaceAll('-', '+').replaceAll('_', '/')).charCodeAt(0);

// An uncompressed P-256 point: 65 bytes starting 0x04.
export function isPushPublicKey(value: string): boolean {
  return PUSH_PUBLIC_KEY.test(value) && firstByte(value) === 0x04;
}

export function isPushAuthSecret(value: string): boolean {
  return PUSH_AUTH_SECRET.test(value);
}

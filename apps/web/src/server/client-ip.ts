import { isIP } from 'node:net';

// Only the last X-Forwarded-For entry was written by the nearest proxy; anything left of it may come from the client.
export function resolveClientIp(socketIp: string | null, forwardedFor: string | null, trustProxy: boolean): string | null {
  if (!trustProxy || forwardedFor === null) return socketIp;
  const last = forwardedFor.slice(forwardedFor.lastIndexOf(',') + 1).trim();
  return isIP(last) === 0 ? socketIp : last;
}

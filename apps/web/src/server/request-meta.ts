import type { RequestMeta } from '@archlin/platform/server';
import { getRequestHeader, getRequestIP } from '@tanstack/react-start/server';
import { resolveClientIp } from './client-ip';
import { getContainer } from './container';

// X-Forwarded-For is read only when env says a trusted proxy sits in front; otherwise it is client-controlled.
export function getRequestMeta(): RequestMeta {
  return {
    ip: resolveClientIp(getRequestIP() ?? null, getRequestHeader('x-forwarded-for') ?? null, getContainer().env.trustProxy),
    userAgent: getRequestHeader('user-agent') ?? null,
  };
}

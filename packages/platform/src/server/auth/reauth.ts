import { ForbiddenError } from '@archlin/kernel';
import type { AuthContext } from './sessions';

// Sensitive actions need a password confirmation in the last ten minutes (spec 13.4 K1).
export function requireRecentReauth(ctx: AuthContext, now: Date): void {
  if (ctx.reauthUntil === null || ctx.reauthUntil.getTime() <= now.getTime()) {
    throw new ForbiddenError('reauth_required', 'Konfirmasi ulang password diperlukan');
  }
}

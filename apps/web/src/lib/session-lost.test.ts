import { describe, expect, it } from 'vitest';
import { AppError } from '../server/errors';
import { redirectIfSessionLost } from './session-lost';

const appError = (status: number, code: string) => new AppError({ status, code, message: code });

describe('redirectIfSessionLost', () => {
  it('sends a lost session to sign-in and says it did', () => {
    const went: string[] = [];
    expect(redirectIfSessionLost(appError(401, 'unauthenticated'), (to) => void went.push(to))).toBe(true);
    expect(went).toEqual(['/login']);
  });

  it('leaves every other failure to the screen', () => {
    const went: string[] = [];
    const go = (to: string) => void went.push(to);
    expect(redirectIfSessionLost(appError(401, 'invalid_credentials'), go)).toBe(false);
    expect(redirectIfSessionLost(appError(500, 'internal_error'), go)).toBe(false);
    expect(redirectIfSessionLost(new Error('offline'), go)).toBe(false);
    expect(went).toEqual([]);
  });
});

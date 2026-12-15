import type { APIRequestContext } from '@playwright/test';
import { generate } from 'otplib';

// The server runs on a controllable clock in test mode, so codes are computed against its time, not the runner's.
export async function serverNow(request: APIRequestContext): Promise<Date> {
  return clockCall(request, { advanceMs: 0 });
}

export async function advanceClock(request: APIRequestContext, ms: number): Promise<void> {
  await clockCall(request, { advanceMs: ms });
}

export async function setServerClock(request: APIRequestContext, at: Date): Promise<void> {
  await clockCall(request, { setIso: at.toISOString() });
}

// The clock is shared by every spec in a run and only resetAccount is per test, so a test that moves it puts it back.
export async function keepingServerClock(request: APIRequestContext, run: () => Promise<void>): Promise<void> {
  const before = await serverNow(request);
  try {
    await run();
  } finally {
    await setServerClock(request, before);
  }
}

async function clockCall(request: APIRequestContext, body: { advanceMs: number } | { setIso: string }): Promise<Date> {
  const response = await request.post('/__test/clock', { data: body });
  if (!response.ok()) throw new Error(`/__test/clock answered ${response.status()}`);
  const { now } = (await response.json()) as { now: string };
  return new Date(now);
}

export async function totpCode(secret: string, at: Date): Promise<string> {
  return generate({ secret, epoch: Math.floor(at.getTime() / 1000) });
}

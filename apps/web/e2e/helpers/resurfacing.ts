import type { APIRequestContext, Page } from '@playwright/test';
import { addDays, localDate } from '@archlin/platform/contracts';
import { createPage, createSpace } from './knowledge';
import { serverNow } from './totp';

// The owner's date on the server's controllable clock; setup takes the browser zone, which the config fixes to Jakarta.
export async function serverDay(request: APIRequestContext, offsetDays = 0): Promise<string> {
  return addDays(localDate(await serverNow(request), 'Asia/Jakarta'), offsetDays);
}

// Catatan Kerja sets no review of its own, so only the schedules a spec adds are due.
export async function createNotes(page: Page, titles: readonly string[]): Promise<{ entityId: string; url: string }[]> {
  const { slug } = await createSpace(page, 'Kerja');
  const notes: { entityId: string; url: string }[] = [];
  for (const title of titles) notes.push(await createPage(page, { space: slug, type: 'Catatan Kerja', title }));
  return notes;
}

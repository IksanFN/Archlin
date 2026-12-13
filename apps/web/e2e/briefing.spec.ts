import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { ageView, insertSchedule, resetAccount } from './helpers/db';
import { completeSetup, gotoSettled, reloadSettled } from './helpers/flows';
import { createNotes, serverDay } from './helpers/resurfacing';

test.beforeEach(async () => {
  await resetAccount();
});

const next = (page: Page) => page.getByRole('region', { name: 'Berikutnya' });
const progress = (page: Page) => page.getByRole('progressbar');

// Two reviews: the older one leads because it has waited longer.
async function twoReviews(page: Page, request: APIRequestContext) {
  const [first, second] = await createNotes(page, ['Rollback Postgres 16', 'Rotasi sertifikat']);
  if (!first || !second) throw new Error('two notes were expected');
  await insertSchedule({ entityId: first.entityId, mode: 'spaced', dueOn: await serverDay(request, -3) });
  await insertSchedule({ entityId: second.entityId, mode: 'spaced', dueOn: await serverDay(request) });
  return { first, second };
}

test('Hari ini shows a due review as the focus card and other items as rows', async ({ page, request }) => {
  await completeSetup(page);
  await twoReviews(page, request);

  await gotoSettled(page, '/');

  await expect(next(page).getByRole('heading', { name: 'Rollback Postgres 16' })).toBeVisible();
  for (const name of ['Lupa', 'Samar', 'Ingat']) await expect(next(page).getByRole('button', { name })).toBeVisible();
  const queue = page.getByRole('region', { name: 'Setelah itu' });
  await expect(queue.getByRole('link', { name: 'Rotasi sertifikat' })).toBeVisible();
  await expect(queue.getByRole('button', { name: 'Aksi untuk Rotasi sertifikat' })).toBeVisible();
  await expect(progress(page)).toHaveAccessibleName('0 dari 2 selesai');
});

test('acting on the focus card moves the next item up and fills one progress segment', async ({ page, request }) => {
  await completeSetup(page);
  await twoReviews(page, request);
  await gotoSettled(page, '/');

  // A double-click grades once: its second click must not reach the card that slides in.
  await next(page).getByRole('button', { name: 'Ingat' }).dblclick();

  await expect(next(page).getByRole('heading', { name: 'Rotasi sertifikat' })).toBeVisible();
  await expect(progress(page)).toHaveAccessibleName('1 dari 2 selesai');
  await expect(progress(page)).toHaveAttribute('aria-valuenow', '1');
  await reloadSettled(page);
  await expect(progress(page)).toHaveAccessibleName('1 dari 2 selesai');

  // From the keyboard the focus lands on what is left instead of on the top of the page.
  await next(page).getByRole('button', { name: 'Ingat' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Semua beres hari ini.' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
});

test('all done shows Semua beres hari ini, Mungkin kamu lupa and the recently viewed pages', async ({ page, request }) => {
  await completeSetup(page);
  const [review, old] = await createNotes(page, ['Rollback Postgres 16', 'Nomor rekening']);
  if (!review || !old) throw new Error('two notes were expected');
  await insertSchedule({ entityId: review.entityId, mode: 'spaced', dueOn: await serverDay(request) });
  await ageView(old.entityId, { daysAgo: 90, starred: true });
  await gotoSettled(page, '/');

  await next(page).getByRole('button', { name: 'Ingat' }).click();

  await expect(page.getByRole('heading', { name: 'Semua beres hari ini.' })).toBeVisible();
  await expect(page.getByText(/^Digest berikutnya (hari ini|besok|\p{L}+) pukul 07\.30$/u)).toBeVisible();
  await expect(page.getByText(/^Review terdekat: /)).toBeVisible();
  const forgotten = page.getByRole('region', { name: 'Mungkin kamu lupa' });
  await expect(forgotten.getByRole('link', { name: 'Nomor rekening' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Terakhir dilihat' }).getByRole('link', { name: 'Rollback Postgres 16' })).toBeVisible();

  await forgotten.getByRole('button', { name: 'Jangan tampilkan lagi' }).click();
  await expect(forgotten).toBeHidden();
  // A dismissed suggestion is not a finished item.
  await expect(progress(page)).toHaveAccessibleName('1 dari 1 selesai');
});

test('the sidebar counts what is left today', async ({ page, request }) => {
  await completeSetup(page);
  await twoReviews(page, request);
  await gotoSettled(page, '/');
  const today = page.getByRole('complementary', { name: 'Navigasi utama' }).getByRole('link', { name: 'Hari ini' });
  await expect(today).toHaveAccessibleName('Hari ini 2 perlu dilihat hari ini');

  await next(page).getByRole('button', { name: 'Ingat' }).click();

  await expect(today).toHaveAccessibleName('Hari ini 1 perlu dilihat hari ini');
});

test('a page that is opened from Hari ini is not counted as reviewed', async ({ page, request }) => {
  await completeSetup(page);
  await twoReviews(page, request);
  await gotoSettled(page, '/');

  await next(page).getByRole('link', { name: 'Rollback Postgres 16' }).click();
  await expect(page.getByRole('textbox', { name: 'Judul' })).toHaveValue('Rollback Postgres 16');
  await page.goBack();

  await expect(next(page).getByRole('heading', { name: 'Rollback Postgres 16' })).toBeVisible();
  await expect(progress(page)).toHaveAccessibleName('0 dari 2 selesai');
});

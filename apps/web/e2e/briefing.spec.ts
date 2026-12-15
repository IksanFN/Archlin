import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { ageView, insertSchedule, resetAccount, scheduleRows, scheduleStep, setReviewHistoryReadable } from './helpers/db';
import { completeSetup, gotoSettled, reloadSettled } from './helpers/flows';
import { createPage, createSpace, waitSaved } from './helpers/knowledge';
import { createNotes, serverDay } from './helpers/resurfacing';
import { advanceClock, keepingServerClock } from './helpers/totp';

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

const bell = (page: Page) => page.getByRole('button', { name: 'Ingatkan aku' });

const choose = async (page: Page, name: string) => {
  await bell(page).click();
  await page.getByRole('menuitemradio', { name }).click();
};

// "14 Des" for the day this many days ahead on the server clock.
async function shortDay(request: APIRequestContext, offset: number): Promise<string> {
  const day = await serverDay(request, offset);
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
}

test('Review berkala from Ingatkan aku shows the schedule under the title', async ({ page, request }) => {
  await completeSetup(page);
  const [note] = await createNotes(page, ['Rotasi sertifikat']);
  if (!note) throw new Error('a note was expected');

  await choose(page, 'Review berkala');

  await expect(page.getByText('Pengingat disimpan.')).toBeVisible();
  const meta = page.getByText(`Review berkala · berikutnya ${await shortDay(request, 1)}`);
  await expect(meta).toBeVisible();

  // Picking the checked review again must not put it back on the first rung.
  await scheduleStep(note.entityId, 3);
  await reloadSettled(page);
  await bell(page).click();
  await expect(page.getByRole('menuitemradio', { name: 'Review berkala' })).toBeChecked();
  await page.getByRole('menuitemradio', { name: 'Review berkala' }).click();
  await expect(page.getByRole('menu')).toBeHidden();
  expect(await scheduleStep(note.entityId)).toBe(3);
});

test('Sekali pada refuses a past date and saves a date with a time', async ({ page, request }) => {
  await completeSetup(page);
  await createNotes(page, ['Perpanjang domain']);

  await choose(page, 'Sekali pada…');
  const dialog = page.getByRole('dialog', { name: 'Ingatkan sekali pada' });
  await dialog.getByLabel('Tanggal').fill(await serverDay(request, -1));
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Tanggal sudah lewat. Pilih hari ini atau setelahnya.');

  await dialog.getByLabel('Tanggal').fill(await serverDay(request, 10));
  await dialog.getByLabel('Jam (opsional)').fill('09:00');
  await dialog.getByRole('button', { name: 'Simpan' }).click();

  await expect(dialog).toBeHidden();
  await expect(bell(page)).toBeFocused();
  await expect(page.getByText(`Sekali pada ${await shortDay(request, 10)}, 09.00`)).toBeVisible();
});

test('Tidak removes the manual reminder and keeps field reminders listed', async ({ page, request }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  // Info Bisnis schedules a review of its own and reminds seven days before "Berlaku sampai".
  await createPage(page, { space: slug, type: 'Info Bisnis', title: 'Kontrak vendor' });
  await page.getByLabel('Berlaku sampai').fill(await serverDay(request, 30));
  await waitSaved(page);

  await choose(page, 'Tidak');

  await expect(page.getByText('Pengingat disimpan.')).toBeVisible();
  await expect(page.getByText(/Review berkala ·/)).toHaveCount(0);
  await bell(page).click();
  await expect(page.getByRole('menuitemradio', { name: 'Tidak' })).toBeChecked();
  await expect(page.getByRole('menuitem', { name: `Berlaku sampai · diingatkan ${await shortDay(request, 23)}` })).toBeVisible();
});

test('a slow reload of the menu does not undo the reminder just saved', async ({ page, request }) => {
  await completeSetup(page);
  await createNotes(page, ['Rotasi sertifikat']);
  // The reload that opening the menu starts answers with what it read before the save, but only after it.
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let holding = false;
  await page.route('**/_serverFn/**', async (route) => {
    if (holding) return route.continue();
    holding = true;
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await bell(page).click();
  await expect.poll(() => holding).toBe(true);
  await page.getByRole('menuitemradio', { name: 'Review berkala' }).click();
  const meta = page.getByText(`Review berkala · berikutnya ${await shortDay(request, 1)}`);
  await expect(meta).toBeVisible();

  const answered = page.waitForResponse((response) => response.url().includes('/_serverFn/'));
  release();
  await answered;

  await expect(meta).toBeVisible();
  await bell(page).click();
  await expect(page.getByRole('menuitemradio', { name: 'Review berkala' })).toBeChecked();
});

test('M6: Review berkala from Ingatkan aku appears the next day and Ingat moves it three days ahead', async ({ page, request }) => {
  await completeSetup(page);
  const [note] = await createNotes(page, ['Rotasi sertifikat']);
  if (!note) throw new Error('a note was expected');
  await choose(page, 'Review berkala');
  await expect(page.getByText('Pengingat disimpan.')).toBeVisible();

  await keepingServerClock(request, async () => {
    await advanceClock(request, 24 * 60 * 60_000);
    await gotoSettled(page, '/');
    await expect(next(page).getByRole('heading', { name: 'Rotasi sertifikat' })).toBeVisible();
    await expect(next(page)).toContainText('Review pertama');

    // A double-click grades once, so the schedule climbs one rung and not two.
    await next(page).getByRole('button', { name: 'Ingat' }).dblclick();

    await expect(page.getByRole('heading', { name: 'Semua beres hari ini.' })).toBeVisible();
    expect(await scheduleRows(note.entityId)).toEqual([
      { origin: 'manual', mode: 'spaced', step: 1, dueOn: await serverDay(request, 3), status: 'active' },
    ]);
  });
});

test('retrying a failed section also refreshes the sidebar count', async ({ page, request }) => {
  await completeSetup(page);
  const [pinned, review] = await createNotes(page, ['Nomor darurat', 'Rollback Postgres 16']);
  if (!pinned || !review) throw new Error('two notes were expected');
  await insertSchedule({ entityId: pinned.entityId, mode: 'daily', dueOn: await serverDay(request) });
  await insertSchedule({ entityId: review.entityId, mode: 'spaced', dueOn: await serverDay(request) });
  const today = page.getByRole('complementary', { name: 'Navigasi utama' }).getByRole('link', { name: /^Hari ini/ });

  await setReviewHistoryReadable(false);
  try {
    await gotoSettled(page, '/');
    await expect(page.getByText('Waktunya diingat gagal dimuat.')).toBeVisible();
    await expect(today).toHaveAccessibleName('Hari ini 1 perlu dilihat hari ini');

    await setReviewHistoryReadable(true);
    await page.getByRole('button', { name: 'Coba lagi' }).click();

    await expect(page.getByRole('region', { name: 'Setelah itu' }).getByRole('link', { name: 'Rollback Postgres 16' })).toBeVisible();
    await expect(today).toHaveAccessibleName('Hari ini 2 perlu dilihat hari ini');
  } finally {
    await setReviewHistoryReadable(true);
  }
});

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { inboxItems, resetAccount } from './helpers/db';
import { completeSetup } from './helpers/flows';

test.beforeEach(async () => {
  await resetAccount();
});

const quickNote = (page: Page) => page.getByRole('dialog', { name: 'Catat cepat' });

async function openQuickNote(page: Page): Promise<void> {
  // The URL changes before the app shell renders, and a key pressed in that gap reaches nobody.
  await expect(page.getByRole('button', { name: 'Catat cepat' })).toBeVisible();
  await page.keyboard.press('Control+Alt+KeyN');
  await expect(quickNote(page).getByLabel('Catatan')).toBeFocused();
}

// Lets the server store the first capture and then loses its answer, which only a stable capture id survives.
async function loseFirstCaptureAnswer(page: Page): Promise<() => boolean> {
  let lost = false;
  await page.route('**/_serverFn/**', async (route) => {
    if (lost || !(route.request().postData() ?? '').includes('clientCaptureId')) return route.continue();
    lost = true;
    await route.fetch();
    return route.abort('connectionreset');
  });
  return () => lost;
}

test('the shortcut opens Catat cepat, Ctrl+Enter saves to the Inbox and the badge counts it', async ({ page }) => {
  await completeSetup(page);
  await openQuickNote(page);
  const dialog = quickNote(page);
  const save = dialog.getByRole('button', { name: 'Simpan' });
  await dialog.getByLabel('Catatan').fill('   ');
  await expect(save).toBeDisabled();
  await dialog.getByLabel('Catatan').fill('Perpanjang domain sebelum Jumat');
  await dialog.getByLabel('URL (opsional)').fill('ftp://x');
  await save.click();
  await expect(dialog.getByText('URL harus diawali http:// atau https://.')).toBeVisible();
  await dialog.getByLabel('URL (opsional)').fill('');
  await dialog.getByLabel('Sumber').fill('Catat cepat · Laptop');
  await page.keyboard.press('Control+Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Masuk ke Inbox.')).toBeVisible();
  await expect(page.getByRole('link', { name: /Inbox.*1 item belum dirapikan/ })).toBeVisible();
  expect(await inboxItems()).toEqual([
    expect.objectContaining({ sourceAdapter: 'quick', sourceLabel: 'Catat cepat · Laptop', rawText: 'Perpanjang domain sebelum Jumat' }),
  ]);

  // The label is offered again, and the first Escape closes only the list.
  await openQuickNote(page);
  await dialog.getByLabel('Sumber').click();
  await expect(dialog.getByRole('option', { name: 'Catat cepat · Laptop' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('listbox')).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Sumber').press('ArrowDown');
  await dialog.getByLabel('Sumber').press('Enter');
  await expect(dialog.getByLabel('Sumber')).toHaveValue('Catat cepat · Laptop');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('a failed save keeps the text and saving again stores one item', async ({ page }) => {
  await completeSetup(page);
  const lost = await loseFirstCaptureAnswer(page);
  await openQuickNote(page);
  const dialog = quickNote(page);
  await dialog.getByLabel('Catatan').fill('Rotasi kunci backup');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Belum tersimpan. Teks tetap di sini, coba simpan lagi.');
  expect(lost()).toBe(true);
  await expect(dialog.getByLabel('Catatan')).toHaveValue('Rotasi kunci backup');
  await dialog.getByLabel('Sumber').fill('Ditambahkan setelah gagal');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog).toBeHidden();
  expect(await inboxItems()).toEqual([expect.objectContaining({ sourceLabel: 'Ditambahkan setelah gagal' })]);
});

test('text edited after a lost answer is saved as a second item instead of conflicting forever', async ({ page }) => {
  await completeSetup(page);
  await loseFirstCaptureAnswer(page);
  await openQuickNote(page);
  const dialog = quickNote(page);
  await dialog.getByLabel('Catatan').fill('Versi pertama');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('Catatan').fill('Versi kedua');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Versi sebelumnya sudah masuk Inbox.');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog).toBeHidden();
  expect((await inboxItems()).map((item) => item.rawText)).toEqual(['Versi pertama', 'Versi kedua']);
});

test('the floating button opens Catat cepat on a phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await completeSetup(page);
  await page.getByRole('button', { name: 'Catat cepat' }).click();
  await expect(quickNote(page)).toBeVisible();
});

import { expect, test } from '@playwright/test';
import { resetAccount } from './helpers/db';
import { completeSetup, gotoSettled } from './helpers/flows';
import { createPage, createSpace, editorOf, menu, waitSaved } from './helpers/knowledge';
import { createRunbook, embedPending, setEmbeddingAvailable, waitForModelReady } from './helpers/search';

const RUNBOOK_G01 = {
  title: 'Rollback Postgres 16 setelah migrasi gagal',
  summary: 'Mengembalikan database Postgres 16 ke snapshot sebelum migrasi saat migrasi skema gagal.',
  body: 'Hentikan aplikasi web dan worker. Pulihkan snapshot volume yang diambil sebelum migrasi, lalu jalankan pg_restore dengan opsi --clean.',
} as const;

const DEGRADED_COPY = 'Pencarian makna sedang tidak tersedia. Hasil memakai kata saja.';

test.beforeEach(async () => {
  await resetAccount();
});

test('spec 16.7 #2: a query without the note words finds it with the meaning reason', async ({ page }) => {
  test.setTimeout(180_000);
  await completeSetup(page);
  await waitForModelReady(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createRunbook(page, { space: slug, ...RUNBOOK_G01 });
  await embedPending(page);

  const query = 'cara balikin db kalau migrasi gagal';
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Cari catatan' });
  await expect(input).toBeFocused();
  await input.fill(query);

  const firstOption = page.getByRole('listbox', { name: 'Hasil' }).getByRole('option').first();
  await expect(firstOption).toContainText(RUNBOOK_G01.title);

  await gotoSettled(page, '/search?q=' + encodeURIComponent(query));
  const top = page.getByRole('article').first();
  await expect(top).toContainText(RUNBOOK_G01.title);
  await expect(top.getByRole('list', { name: 'Alasan cocok' })).toContainText('Cocok secara makna');
});

test('M3: turning embedding off keeps search working with the degraded marker', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createRunbook(page, { space: slug, ...RUNBOOK_G01 });

  await setEmbeddingAvailable(page, false);
  try {
    await gotoSettled(page, '/search?q=rollback');
    const top = page.getByRole('article').first();
    await expect(top).toContainText(RUNBOOK_G01.title);
    await expect(top.getByRole('list', { name: 'Alasan cocok' }).getByText('Kata', { exact: true })).toBeVisible();
    await expect(page.locator('[data-slot="inline-status"]').filter({ hasText: DEGRADED_COPY })).toBeVisible();

    await page.keyboard.press('Control+k');
    const input = page.getByRole('combobox', { name: 'Cari catatan' });
    await expect(input).toBeFocused();
    await input.fill('rollback');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(DEGRADED_COPY)).toBeVisible();
    await expect(dialog.getByRole('option', { name: new RegExp(RUNBOOK_G01.title) })).toBeVisible();
  } finally {
    await setEmbeddingAvailable(page, true);
  }
});

test('rename, trash and restore are reflected in search at once', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createRunbook(page, { space: slug, ...RUNBOOK_G01 });

  const renamed = 'Pemulihan basis data pasca migrasi';
  await page.getByRole('textbox', { name: 'Judul' }).fill(renamed);
  await waitSaved(page);

  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Cari catatan' });
  await expect(input).toBeFocused();
  await input.fill('Pemulihan basis data');
  await expect(page.getByRole('option', { name: new RegExp(renamed) })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toBeHidden();

  await menu(page, 'Pindahkan ke Trash');
  await expect(page.getByText('Halaman ini ada di Trash. Isinya hanya bisa dibaca.')).toBeVisible();

  await page.keyboard.press('Control+k');
  await expect(input).toBeFocused();
  await input.fill('Pemulihan basis data');
  await expect(page.getByText('Tidak ada yang cocok dengan “Pemulihan basis data”.')).toBeVisible();
  await expect(page.getByRole('option', { name: new RegExp(renamed) })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(input).toBeHidden();

  await gotoSettled(page, '/settings/trash');
  await page.getByRole('button', { name: 'Pulihkan' }).click();
  await expect(page.getByRole('heading', { name: 'Trash kosong' })).toBeVisible();

  await page.keyboard.press('Control+k');
  await expect(input).toBeFocused();
  await input.fill('Pemulihan basis data');
  await expect(page.getByRole('option', { name: new RegExp(renamed) })).toBeVisible();
});

test('the [[ picker still suggests pages through the search index', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createRunbook(page, { space: slug, ...RUNBOOK_G01 });
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Catatan rilis' });

  await editorOf(page).click();
  await page.keyboard.type('[[rollb');
  const picker = page.getByRole('listbox', { name: 'Pilih halaman untuk ditautkan' });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('option', { name: new RegExp(RUNBOOK_G01.title) })).toBeVisible();
});

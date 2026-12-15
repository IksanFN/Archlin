import { pdfFixture, PNG_BYTES } from '@archlin/testing/files';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createApiToken, postShare } from './helpers/capture';
import { insertApiTokens, insertInboxItems, insertSchedule, insertTrigger, resetAccount, setWorkerHeartbeat } from './helpers/db';
import { expectNoA11yViolations, expectReadablePlaceholders } from './helpers/a11y';
import { ACCOUNT, completeSetup, openAccountMenu, signOut, gotoSettled, reloadSettled } from './helpers/flows';
import { filePayload } from './helpers/files';
import { createPage, createSpace, editorOf, insertWikiLink, menu, typeInEditor, waitSaved } from './helpers/knowledge';
import { createNotes, runNotificationWorker, serverDay, standInForBlockedWorker, standInForPush } from './helpers/resurfacing';
import { createPageWithBody, embedPending, setEmbeddingAvailable, tagCurrentPage, waitForModelReady } from './helpers/search';
import { serverNow } from './helpers/totp';

for (const theme of ['light', 'dark'] as const) {
  test(`has no axe violations in ${theme} mode`, async ({ page }) => {
    await resetAccount();
    await page.addInitScript((chosen) => window.localStorage.setItem('archlin.theme', chosen), theme);

    const check = async (path: string): Promise<void> => {
      await gotoSettled(page, path);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expectNoA11yViolations(page);
    };

    await check('/setup');
    await completeSetup(page);
    await check('/');
    await check('/settings/security');
    await signOut(page);
    await check('/login');
    await check('/login/totp');
  });
}

async function startAtLogin(page: Page): Promise<void> {
  await resetAccount();
  await completeSetup(page);
  await signOut(page);
}

test('completes login with the keyboard only', async ({ page }) => {
  await startAtLogin(page);
  await gotoSettled(page, '/login');
  // The email field takes focus on load, so the skip link is the stop right before it.
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('link', { name: 'Lewati ke konten' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Email')).toBeFocused();
  await page.keyboard.type(ACCOUNT.email);
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
  await page.keyboard.type(ACCOUNT.password);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/');
});

test('returns focus after closing a dialog with Escape', async ({ page }) => {
  await resetAccount();
  await completeSetup(page);
  await gotoSettled(page, '/settings/security');
  const trigger = page.getByRole('button', { name: 'Ganti password' });
  await trigger.click();
  await expect(page.getByRole('dialog', { name: 'Ganti password' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('theme choice persists across reloads', async ({ page }) => {
  await resetAccount();
  await completeSetup(page);
  await openAccountMenu(page);
  await page.getByRole('menuitemradio', { name: 'Terang' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await reloadSettled(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('the page screen has exactly one h1 that names the page', async ({ page }) => {
  await resetAccount();
  await completeSetup(page);
  await page.getByRole('button', { name: 'Buat space' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Buat space' });
  await dialog.getByLabel('Nama').fill('Kerja');
  await dialog.getByRole('button', { name: 'Buat space' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('main').getByRole('button', { name: 'Halaman baru' }).first().click();
  await page.getByRole('menuitem', { name: 'Quick Note' }).click();
  await expect(page).toHaveURL(/\/s\/kerja\/p\//);

  const headings = page.getByRole('heading', { level: 1 });
  await expect(headings).toHaveCount(1);
  await expect(headings).toHaveText('Tanpa judul');
  await page.getByRole('textbox', { name: 'Judul' }).fill('Rencana rilis');
  await expect(headings).toHaveText('Rencana rilis');
  await expectNoA11yViolations(page);
});

async function applyTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((chosen) => window.localStorage.setItem('archlin.theme', chosen), theme);
  await reloadSettled(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

test('M1 screens pass axe in light and dark', async ({ page, context }) => {
  test.setTimeout(240_000);
  await resetAccount();
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  const main = await createPage(page, { space: slug, type: 'Runbook', title: 'Prosedur' });
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Sampah' });
  await page.getByRole('button', { name: 'Opsi halaman' }).click();
  await page.getByRole('menuitem', { name: 'Pindahkan ke Trash' }).click();
  await expect(page.getByText('Halaman ini ada di Trash. Isinya hanya bisa dibaca.')).toBeVisible();
  await gotoSettled(page, main.url);

  for (const theme of ['light', 'dark'] as const) {
    await applyTheme(page, theme);

    await gotoSettled(page, `/s/${slug}`);
    await expect(page.getByRole('region', { name: 'Halaman akar' })).toBeVisible();
    await expectNoA11yViolations(page);

    await gotoSettled(page, main.url);
    await expect(page.getByRole('button', { name: 'Kartu Konteks' })).toHaveAttribute('aria-expanded', 'true');
    await expect(editorOf(page)).toBeVisible();
    await expectNoA11yViolations(page);

    await page.getByRole('button', { name: 'Opsi halaman' }).click();
    await page.getByRole('menuitem', { name: 'Pindahkan ke…' }).click();
    const moveDialog = page.getByRole('dialog', { name: /Pindahkan/ });
    await expect(moveDialog.getByRole('treeitem', { name: 'Akar space' })).toBeVisible();
    await expectNoA11yViolations(page);
    await page.keyboard.press('Escape');
    await expect(moveDialog).toBeHidden();

    // The first tab saves a change the second tab has not seen, so the second tab's edit conflicts.
    // The second tab opens only now: with a second live page Firefox crashes while axe walks the first one.
    const second = await context.newPage();
    await gotoSettled(second, main.url);
    await expect(editorOf(second)).toBeVisible();
    await editorOf(page).click();
    await page.keyboard.type(` ${theme}`);
    await waitSaved(page);
    await editorOf(second).click();
    await second.keyboard.type(' lokal');
    const conflict = second.getByRole('dialog', { name: 'Halaman ini berubah di tab atau perangkat lain' });
    await expect(conflict).toBeVisible();
    await expectNoA11yViolations(second);
    await conflict.getByRole('button', { name: 'Muat versi terbaru' }).click();
    await expect(conflict).toBeHidden();
    await second.close();

    await gotoSettled(page, '/settings/trash');
    await expect(page.getByText('Sampah').first()).toBeVisible();
    await expectNoA11yViolations(page);

    await gotoSettled(page, '/settings/note-types');
    await expect(page.getByRole('link', { name: 'Runbook' })).toBeVisible();
    await expectNoA11yViolations(page);
    await page.getByRole('link', { name: 'Runbook' }).click();
    await expect(page.getByLabel('Nama tipe', { exact: true })).toBeVisible();
    await expectNoA11yViolations(page);
  }
});

// Muted text on a hovered row's overlay was about 4.4:1 in light mode; the pointer only rests there by chance, so it failed intermittently.
test('space home rows keep their muted text readable while hovered', async ({ page }) => {
  await resetAccount();
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Catatan' });
  for (const theme of ['light', 'dark'] as const) {
    await applyTheme(page, theme);
    await gotoSettled(page, `/s/${slug}`);
    const recent = page.getByRole('region', { name: 'Baru diubah' });
    await expect(recent).toBeVisible();
    await recent.getByRole('link').first().hover();
    await expectNoA11yViolations(page);
  }
});

test('the save status is announced politely', async ({ page }) => {
  await resetAccount();
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Status simpan' });

  const status = page.locator('[data-slot="save-status"] [role="status"]');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  // A routine save is visible but never announced.
  await expect(status).toHaveText('');

  await page.route('**/_serverFn/kb-save-page', (route) => route.abort('failed'));
  await editorOf(page).click();
  await page.keyboard.type('gagal disimpan');
  await expect(status).toHaveText('Gagal menyimpan. Mencoba lagi…');
});

test('M2 surfaces pass axe in light and dark', async ({ page }) => {
  test.setTimeout(300_000);
  await resetAccount();
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Rollback Postgres' });
  const source = await createPage(page, { space: slug, type: 'Quick Note', title: 'Sumber' });
  // Each link sits in a sentence of its own: two links side by side are not the shape of a page worth judging by target size.
  await typeInEditor(page, 'Prosedur pemulihan ada di ');
  await insertWikiLink(page, 'Rollback', 'Rollback Postgres');
  await typeInEditor(page, ' untuk dibaca sebelum rilis.');
  await page.keyboard.press('Enter');
  await typeInEditor(page, 'Bagian berikutnya masih disusun di ');
  await insertWikiLink(page, 'Belum ada', 'create');
  await typeInEditor(page, ' dan belum bisa dibuka.');
  await menu(page, 'Lampiran');
  await page
    .getByRole('complementary', { name: 'Lampiran' })
    .or(page.getByRole('dialog', { name: 'Lampiran' }))
    .locator('input[type="file"]')
    .setInputFiles(filePayload('laporan.pdf', 'application/pdf', pdfFixture('Halo')));
  await expect(editorOf(page).locator('[data-attachment]', { hasText: 'laporan.pdf' })).toBeVisible();
  await page.keyboard.press('Escape');
  await waitSaved(page);
  await menu(page, 'Simpan versi');
  await page.getByLabel('Nama versi (opsional)').fill('Titik awal');
  await page.getByRole('button', { name: 'Simpan', exact: true }).click();
  await expect(page.getByText('Versi disimpan.')).toBeVisible();
  await typeInEditor(page, ' tambahan');
  await waitSaved(page);

  for (const theme of ['light', 'dark'] as const) {
    await applyTheme(page, theme);
    await gotoSettled(page, source.url);
    await expect(editorOf(page)).toBeVisible();

    await editorOf(page).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' [[Roll');
    await expect(page.getByRole('option', { name: /^Rollback Postgres/ })).toBeVisible();
    await expectNoA11yViolations(page);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Backspace', { delay: 0 });
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');

    await editorOf(page).getByRole('button', { name: 'Belum ada' }).click();
    await expect(page.getByText('Halaman “Belum ada” belum ada.')).toBeVisible();
    await expectNoA11yViolations(page);
    await page.keyboard.press('Escape');
    // The popover leaves with an exit transition and only then hands focus back to the editor, which scrolls the caret into
    // view; opening the page menu before that would have the page jump under it.
    await expect(page.getByText('Halaman “Belum ada” belum ada.')).toBeHidden();
    await expect(editorOf(page)).toBeFocused();

    await menu(page, 'Riwayat versi');
    await page.getByRole('button', { name: /Titik awal/ }).click();
    await expect(page.getByText('Ditambah: ').first()).toBeVisible();
    await expectNoA11yViolations(page);
    await page.keyboard.press('Escape');

    await menu(page, 'Lampiran');
    await expect(page.getByRole('complementary', { name: 'Lampiran' })).toContainText('laporan.pdf');
    await expectNoA11yViolations(page);
    await page.keyboard.press('Escape');
  }
});

test('clicking the input surface focuses the input', async ({ page }) => {
  await resetAccount();
  await completeSetup(page);
  await gotoSettled(page, '/settings/security');
  const input = page.getByLabel('Nama tampilan');
  const frame = input.locator('..');
  for (const theme of ['light', 'dark'] as const) {
    await applyTheme(page, theme);
    const box = await frame.boundingBox();
    if (box === null) throw new Error('The display name field must be visible');
    const points = [
      { x: box.width / 2, y: 4 },
      { x: box.width / 2, y: box.height - 4 },
      { x: 4, y: box.height / 2 },
      { x: box.width - 4, y: box.height / 2 },
    ];
    for (const point of points) {
      await page.getByRole('heading', { level: 1 }).click();
      await page.mouse.click(box.x + point.x, box.y + point.y);
      await expect(input).toBeFocused();
    }
  }
});

test('M3 degraded, filtered, hovered and status dialog surfaces pass axe in light and dark', async ({ page, request }) => {
  test.setTimeout(240_000);
  await resetAccount();
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Rotasi sertifikat TLS', body: 'pasang rantai intermediate' });
  await tagCurrentPage(page, 'jaringan');
  const now = await serverNow(request);
  await setWorkerHeartbeat({ secondsAgo: 5, embedding: 'ready', now });

  for (const theme of ['light', 'dark'] as const) {
    await applyTheme(page, theme);

    await setEmbeddingAvailable(page, false);
    try {
      await gotoSettled(page, '/');
      await expect(page.getByRole('tree', { name: 'Halaman dan space' }).getByRole('link', { name: 'Kerja', exact: true })).toBeVisible();
      await page.keyboard.press('Control+k');
      const combobox = page.getByRole('combobox', { name: 'Cari catatan' });
      await expect(combobox).toBeFocused();
      await combobox.fill('rotasi');
      await expect(page.getByText('Pencarian makna sedang tidak tersedia. Hasil memakai kata saja.')).toBeVisible();
      await expect(page.getByRole('option', { name: /Rotasi sertifikat TLS/ })).toBeVisible();
      await expectNoA11yViolations(page);

      await combobox.fill('xqzvplorbt');
      await expect(page.getByText('Tidak ada yang cocok dengan “xqzvplorbt”.')).toBeVisible();
      await expectNoA11yViolations(page);
      await page.keyboard.press('Escape');
      await expect(combobox).toBeHidden();

      await gotoSettled(page, '/search?q=rotasi');
      const main = page.getByRole('main');
      await main.getByLabel('Space', { exact: true }).selectOption({ label: 'Kerja' });
      const tags = main.getByRole('combobox', { name: 'Tag', exact: true });
      await tags.fill('jar');
      await main.getByRole('option', { name: 'jaringan' }).click();
      await expect(main.getByRole('button', { name: 'Hapus filter' })).toBeVisible();
      await expect(page.locator('[data-slot="inline-status"]').filter({ hasText: 'Pencarian makna sedang tidak tersedia.' })).toBeVisible();
      await page.getByRole('article').first().hover();
      await expectNoA11yViolations(page);
    } finally {
      await setEmbeddingAvailable(page, true);
    }

    await gotoSettled(page, '/settings/system');
    await expect(page.getByRole('region', { name: 'Job gagal' }).getByText('Tidak ada job gagal.')).toBeVisible();
    await expectNoA11yViolations(page);

    await page.getByRole('button', { name: 'Re-index semua' }).click();
    await expect(page.getByRole('dialog', { name: 'Re-index semua catatan?' })).toBeVisible();
    await expectNoA11yViolations(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Re-index semua catatan?' })).toBeHidden();
  }
});

test('M5 inbox, quick note, share confirmation and API token screens pass axe in light and dark', async ({ page }) => {
  test.setTimeout(240_000);
  await resetAccount();
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  const body = 'Backup harian database produksi dijalankan pukul dua pagi';
  await createPageWithBody(page, { space: slug, title: 'Jadwal backup', body });
  await waitForModelReady(page);
  await embedPending(page);
  const { id } = await postShare(page, { text: body, file: { name: 'jadwal.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BYTES) } });
  // An item older than a week, so the amber age is on screen too.
  await insertInboxItems(1, { ageDays: 10 });
  await insertApiTokens(2);

  for (const theme of ['light', 'dark'] as const) {
    await applyTheme(page, theme);

    await gotoSettled(page, `/inbox?item=${id}`);
    const suggestions = page.getByRole('region', { name: 'Mungkin sudah ada catatannya' });
    await expect(suggestions.locator('[data-duplicate]')).toBeVisible();
    await expectNoA11yViolations(page);

    await page.keyboard.press('Control+Alt+KeyN');
    const quickNote = page.getByRole('dialog', { name: 'Catat cepat' });
    await expect(quickNote.getByLabel('Catatan')).toBeFocused();
    await expectNoA11yViolations(page);
    await expectReadablePlaceholders(quickNote);
    await page.keyboard.press('Escape');
    await expect(quickNote).toBeHidden();

    for (const name of ['Jadikan catatan baru', 'Tambahkan ke catatan']) {
      await page.getByRole('group', { name: 'Aksi item' }).getByRole('button', { name }).click();
      const triage = page.getByRole('dialog', { name });
      await expect(triage.getByRole('button', { name: 'Batal' })).toBeVisible();
      // Both load what they offer after they open.
      await expect(triage.getByRole('option', { name: /Jadwal backup/ }).or(triage.getByRole('treeitem', { name: 'Tanpa induk' }))).toBeVisible();
      await expectNoA11yViolations(page);
      await expectReadablePlaceholders(triage);
      await page.keyboard.press('Escape');
      await expect(triage).toBeHidden();
    }

    await page.getByRole('group', { name: 'Aksi item' }).getByRole('button', { name: 'Tunda' }).click();
    await page.getByRole('menuitem', { name: 'Pilih tanggal…' }).click();
    const snooze = page.getByRole('dialog', { name: 'Tunda sampai tanggal' });
    await expect(snooze).toBeVisible();
    await expectNoA11yViolations(page);
    await page.keyboard.press('Escape');
    await expect(snooze).toBeHidden();

    await gotoSettled(page, `/capture/share/done?id=${id}`);
    await expect(page.getByRole('heading', { level: 1, name: /Tersimpan di Inbox/ })).toBeVisible();
    await expectNoA11yViolations(page);

    await gotoSettled(page, '/settings/api-tokens');
    await expect(page.getByRole('list', { name: 'Token API' })).toBeVisible();
    await expectNoA11yViolations(page);
    await page.getByRole('button', { name: 'Buat token' }).click();
    const create = page.getByRole('dialog', { name: 'Buat token' });
    await expect(create).toBeVisible();
    await expectNoA11yViolations(page);
    await page.keyboard.press('Escape');
    await expect(create).toBeHidden();
    await createApiToken(page, `Skrip ${theme}`);
    await expect(page.getByRole('dialog', { name: 'Salin token sekarang' })).toBeVisible();
    await expectNoA11yViolations(page);
    await page.getByRole('button', { name: 'Selesai' }).click();
  }
});

test('M6 Hari ini, Terkait, warnings, dialogs and notification settings pass axe in light and dark', async ({ page, request }) => {
  test.setTimeout(240_000);
  await resetAccount();
  await standInForPush(page, 'https://fcm.googleapis.com/fcm/send/e2e-a11y');
  await standInForBlockedWorker(page);
  await completeSetup(page);
  const [rollback, rotasi, freeze, panduan] = await createNotes(page, ['Rollback Postgres', 'Rotasi sertifikat', 'Freeze rilis', 'Panduan deploy']);
  if (!rollback || !rotasi || !freeze || !panduan) throw new Error('four notes were expected');
  // A focus card and a queue row, and two warnings plus one plain rule that all point at one page.
  await insertSchedule({ entityId: rollback.entityId, mode: 'spaced', dueOn: await serverDay(request, -3) });
  await insertSchedule({ entityId: rotasi.entityId, mode: 'spaced', dueOn: await serverDay(request) });
  await insertTrigger(freeze.entityId, { type: 'entity', value: rollback.entityId, severity: 'warning', message: 'Tunda sampai Senin.' });
  await insertTrigger(panduan.entityId, { type: 'entity', value: rollback.entityId, severity: 'warning' });
  await insertTrigger(rotasi.entityId, { type: 'entity', value: rollback.entityId });
  await runNotificationWorker(request);
  await gotoSettled(page, '/settings/notifications');
  await page.getByRole('button', { name: 'Aktifkan notifikasi di perangkat ini' }).click();
  await expect(page.getByText('Notifikasi aktif di perangkat ini.')).toBeVisible();

  for (const theme of ['light', 'dark'] as const) {
    await applyTheme(page, theme);

    await gotoSettled(page, '/');
    await expect(page.getByRole('region', { name: 'Berikutnya' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Setelah itu' })).toBeVisible();
    await expectNoA11yViolations(page);

    await gotoSettled(page, rollback.url);
    await expect(page.getByRole('region', { name: 'Peringatan dari aturan' }).locator('p')).toHaveCount(2);
    await expect(page.getByRole('complementary', { name: 'Terkait' }).getByRole('link', { name: 'Rotasi sertifikat' })).toBeVisible();
    await expectNoA11yViolations(page);

    await page.getByRole('button', { name: 'Ingatkan aku' }).click();
    await page.getByRole('menuitemradio', { name: 'Sekali pada…' }).click();
    const once = page.getByRole('dialog', { name: 'Ingatkan sekali pada' });
    await expect(once).toBeVisible();
    await expectNoA11yViolations(page);
    await page.keyboard.press('Escape');
    await expect(once).toBeHidden();

    await gotoSettled(page, freeze.url);
    await menu(page, 'Tampilkan catatan ini saat…');
    const rules = page.getByRole('dialog', { name: 'Tampilkan catatan ini saat…' });
    await expect(rules.getByRole('listitem')).toHaveCount(1);
    await expectNoA11yViolations(page);
    await expectReadablePlaceholders(rules);
    await page.keyboard.press('Escape');
    await expect(rules).toBeHidden();

    await gotoSettled(page, '/settings/notifications');
    await expect(page.getByRole('region', { name: 'Perangkat terdaftar' })).toContainText('Chrome di');
    await expectNoA11yViolations(page);
  }
});

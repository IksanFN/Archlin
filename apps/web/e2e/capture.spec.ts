import { PNG_BYTES } from '@archlin/testing/files';
import { expect, test } from '@playwright/test';
import {
  cutServerOffFromWorker,
  queuedCaptureCount,
  reconnectWorker,
  shareViaForm,
  waitForServiceWorker,
  waitForShellCache,
} from './helpers/capture';
import { inboxItems, markInboxItemTriaged, resetAccount } from './helpers/db';
import { ACCOUNT, completeSetup, gotoSettled, openAccountMenu, signIn, signOut } from './helpers/flows';

test.use({ serviceWorkers: 'allow' });

test.beforeEach(async () => {
  await resetAccount();
});

test('a share is stored through the service worker and redirects to the confirmation with its id', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  await shareViaForm(page, {
    text: 'Server prod down, mohon cek',
    files: [{ name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BYTES) }],
  });
  await expect(page).toHaveURL(/\/capture\/share\/done\?id=[0-9a-f-]{36}&ms=\d+$/);
  const id = new URL(page.url()).searchParams.get('id');
  expect(await inboxItems()).toEqual([
    expect.objectContaining({ id, sourceAdapter: 'share', rawText: 'Server prod down, mohon cek', files: 1 }),
  ]);
});

test('a share posted from another site is refused by the worker and stores nothing', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  const action = new URL('/capture/share', page.url()).href;
  await page.route('http://evil.example/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><form method="post" enctype="multipart/form-data" action="${action}"><input type="hidden" name="text" value="Disisipkan situs lain"></form>`,
    }),
  );
  await page.goto('http://evil.example/');
  await Promise.all([
    page.waitForURL(/\/capture\/share\/queued\?error=foreign$/),
    page.locator('form').evaluate((form: HTMLFormElement) => form.submit()),
  ]);
  await expect(page.getByRole('heading', { name: 'Share ditolak' })).toBeVisible();
  expect(await inboxItems()).toEqual([]);
  expect(await queuedCaptureCount(page)).toBe(0);
});

test('a share the device has no room to store is still sent to the server', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the storage quota is set through the Chrome DevTools Protocol');
  await completeSetup(page);
  await waitForServiceWorker(page);
  const origin = new URL(page.url()).origin;
  const cdp = await page.context().newCDPSession(page);
  const { usage } = await cdp.send('Storage.getUsageAndQuota', { origin });
  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: usage });

  await shareViaForm(page, { text: 'Disk HP penuh' });
  await expect(page).toHaveURL(/\/capture\/share\/done\?id=/);
  await cdp.send('Storage.overrideQuotaForOrigin', { origin });
  expect(await inboxItems()).toEqual([expect.objectContaining({ rawText: 'Disk HP penuh' })]);
});

const stored = async (text: string) => (await inboxItems()).filter((item) => item.rawText === text);

test('a share while the server is unreachable stays on the device and is sent once on the next flush', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  await waitForShellCache(page);
  await cutServerOffFromWorker(page);
  // The page that follows has to draw itself from the cached stylesheet.
  await page.context().route('**/assets/*.css', (route) => route.abort('internetdisconnected'));

  await shareViaForm(page, { text: 'Rapat dipindah ke Kamis' });
  await expect(page).toHaveURL(/\/capture\/share\/queued\?cid=/);
  await expect(page.getByRole('heading', { name: 'Disimpan di perangkat' })).toBeVisible();
  await expect(page.getByText('Menunggu koneksi')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Coba kirim sekarang' })).toHaveCSS('height', '52px');

  await page.getByLabel('Sumber').fill('  Grup WA Tim Infra  ');
  await page.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByLabel('Sumber')).toHaveValue('Grup WA Tim Infra');
  expect(await stored('Rapat dipindah ke Kamis')).toHaveLength(0);

  await reconnectWorker(page);
  await page.context().unroute('**/assets/*.css');
  await page.getByRole('button', { name: 'Coba kirim sekarang' }).click();
  await expect(page).toHaveURL(/\/capture\/share\/done\?id=/);
  expect(await stored('Rapat dipindah ke Kamis')).toEqual([expect.objectContaining({ sourceLabel: 'Grup WA Tim Infra' })]);
});

test('an expired session keeps the share for after sign-in', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  await page.context().clearCookies();

  await shareViaForm(page, { text: 'Backup pindah ke jam dua' });
  await expect(page.getByText('Masuk lagi untuk mengirim')).toBeVisible();
  expect(await stored('Backup pindah ke jam dua')).toHaveLength(0);

  await signIn(page);
  await expect.poll(async () => (await stored('Backup pindah ke jam dua')).length).toBe(1);
  await expect.poll(() => queuedCaptureCount(page)).toBe(0);
});

test('sign-out counts unsent captures and clears them only on confirm', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  await cutServerOffFromWorker(page);
  await shareViaForm(page, { text: 'Tertahan di perangkat' });
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: 'Ada 1 tangkapan yang belum terkirim dari perangkat ini' });

  await openAccountMenu(page);
  await page.getByRole('menuitem', { name: 'Keluar' }).click();
  await dialog.getByRole('button', { name: 'Batal' }).click();
  await expect(dialog).toBeHidden();
  expect(await queuedCaptureCount(page)).toBe(1);
  await expect(page.getByRole('button', { name: ACCOUNT.name })).toBeVisible();

  await openAccountMenu(page);
  await page.getByRole('menuitem', { name: 'Keluar' }).click();
  await dialog.getByRole('button', { name: 'Keluar dan hapus' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect.poll(() => queuedCaptureCount(page)).toBe(0);
  expect(await stored('Tertahan di perangkat')).toHaveLength(0);
});

test('sign-out with nothing queued still forgets the source label, Catat cepat draft and last space', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  await waitForShellCache(page);
  await page.evaluate(async () => {
    window.localStorage.setItem('archlin.capture.lastSpace', 'space-id');
    window.sessionStorage.setItem('archlin.quickNote.draft', '{}');
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('archlin-capture');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('meta', 'readwrite');
        tx.objectStore('meta').put('Grup WA Tim Infra', 'lastSourceLabel');
        tx.oncomplete = () => resolve();
      };
    });
  });

  await signOut(page);
  // Forgotten once the sign-in screen is up, so the last write of the page left behind cannot bring them back.
  await expect
    .poll(() =>
      page.evaluate(async () => ({
        lastSpace: window.localStorage.getItem('archlin.capture.lastSpace'),
        draft: window.sessionStorage.getItem('archlin.quickNote.draft'),
        label: await new Promise<unknown>((resolve) => {
          const open = indexedDB.open('archlin-capture');
          open.onsuccess = () => {
            const read = open.result.transaction('meta').objectStore('meta').get('lastSourceLabel');
            read.onsuccess = () => resolve(read.result ?? null);
          };
        }),
      })),
    )
    .toEqual({ lastSpace: null, draft: null, label: null });
});

test('the confirmation shows the share and its save time, and the saved source fills the next share', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  await shareViaForm(page, {
    text: '[04/12/26 14.05] Rudi: Rotasi sertifikat besok pagi',
    files: [{ name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BYTES) }],
  });
  await expect(page.getByText(/Tersimpan di Inbox · \d+,\d detik/)).toBeVisible();
  await expect(page.getByText('Rudi · 14.05')).toBeVisible();
  await expect(page.getByText('Rotasi sertifikat besok pagi', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'File' }).locator('img')).toHaveJSProperty('complete', true);
  await expect(page.getByRole('link', { name: /foto\.png/ })).toBeVisible();

  const save = page.getByRole('button', { name: 'Simpan' });
  await expect(save).toBeDisabled();
  await page.getByLabel('Sumber').fill('Grup WA Tim Infra');
  await save.click();
  await expect(page.getByText('Sumber disimpan.')).toBeVisible();
  await expect(save).toBeDisabled();

  await page.goto('/');
  await waitForServiceWorker(page);
  await shareViaForm(page, { text: 'Server prod down' });
  await expect(page.getByLabel('Sumber')).toHaveValue('Grup WA Tim Infra');
  expect(await stored('Server prod down')).toEqual([expect.objectContaining({ sourceLabel: 'Grup WA Tim Infra' })]);
});

test('an item triaged elsewhere says so and locks its source', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  await shareViaForm(page, { text: 'Sudah dipindah ke catatan' });
  const id = new URL(page.url()).searchParams.get('id') ?? '';
  await markInboxItemTriaged(id);
  await page.getByLabel('Sumber').fill('Terlambat');
  await page.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText('Item ini sudah dirapikan.')).toBeVisible();
  await expect(page.getByLabel('Sumber')).toBeDisabled();
});

test('an unknown or missing id shows the not found screen', async ({ page }) => {
  await completeSetup(page);
  await gotoSettled(page, '/capture/share/done?id=01939f00-0000-7000-8000-000000000000');
  await expect(page.getByRole('heading', { name: 'Halaman tidak ditemukan' })).toBeVisible();
  await gotoSettled(page, '/capture/share/done?id=bukan-uuid');
  await expect(page.getByRole('heading', { name: 'Halaman tidak ditemukan' })).toBeVisible();
});

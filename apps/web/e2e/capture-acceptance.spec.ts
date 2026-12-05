import { PNG_BYTES } from '@archlin/testing/files';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { cutServerOffFromWorker, queuedCaptureCount, reconnectWorker, shareViaForm, waitForServiceWorker } from './helpers/capture';
import { attachmentIdsOf, inboxItems, pageVersion, resetAccount } from './helpers/db';
import { completeSetup, gotoSettled } from './helpers/flows';
import { createSpace } from './helpers/knowledge';
import { createPageWithBody } from './helpers/search';

test.use({ serviceWorkers: 'allow' });

test.beforeEach(async () => {
  await resetAccount();
});

const itemActions = (page: Page) => page.getByRole('group', { name: 'Aksi item' });
const stored = async (text: string) => (await inboxItems()).filter((item) => item.rawText === text);

test('spec 16.7 scenario 3: a multipart share lands in the Inbox and becomes a new page with its source', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await waitForServiceWorker(page);
  await shareViaForm(page, { text: '[04/12/26 14.05] Rudi: Pindah VPN ke WireGuard minggu depan' });
  await page.getByLabel('Sumber').fill('Grup WA Tim Infra');
  await page.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText('Sumber disimpan.')).toBeVisible();
  expect(await inboxItems()).toEqual([expect.objectContaining({ sourceAdapter: 'share', status: 'new' })]);

  await page.getByRole('link', { name: 'Buka Inbox' }).click();
  await itemActions(page).getByRole('button', { name: 'Jadikan catatan baru' }).click();
  const dialog = page.getByRole('dialog', { name: 'Jadikan catatan baru' });
  await dialog.getByLabel('Judul').fill('Pindah VPN ke WireGuard');
  await dialog.getByRole('button', { name: 'Buat catatan' }).click();

  await expect(page.getByRole('textbox', { name: 'Kapan dipakai' })).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/s/${slug}/p/[0-9a-f-]{36}$`));
  await expect(page.getByLabel('Sumber', { exact: true })).toHaveValue('Grup WA Tim Infra');
  await expect(page.locator('.ProseMirror blockquote')).toContainText('Pindah VPN ke WireGuard minggu depan');
  expect(await inboxItems()).toEqual([expect.objectContaining({ status: 'triaged' })]);
});

test('M5: a share whose answer was lost after the commit is sent again and stored once', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  const text = 'Server prod down, mohon cek';
  let dropped = false;
  let reachable = false;
  // Nothing else gets through until the retry, so a background sync cannot deliver the share first.
  await page.context().route('**/capture/share', async (route) => {
    if (!route.request().serviceWorker() || reachable) return route.continue();
    if (dropped) return route.abort('internetdisconnected');
    dropped = true;
    await route.fetch();
    return route.abort('connectionreset');
  });

  await shareViaForm(page, { text });
  await expect(page).toHaveURL(/\/capture\/share\/queued\?cid=/);
  expect(dropped).toBe(true);
  const committed = await stored(text);
  expect(committed).toHaveLength(1);
  expect(await queuedCaptureCount(page)).toBe(1);
  await page.getByLabel('Sumber').fill('Grup WA Tim Infra');
  await page.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByLabel('Sumber')).toHaveValue('Grup WA Tim Infra');

  reachable = true;
  await page.getByRole('button', { name: 'Coba kirim sekarang' }).click();
  await expect(page).toHaveURL(new RegExp(`/capture/share/done\\?id=${committed[0]?.id}`));
  // One item still, and it carries the source typed while it waited on the device.
  expect(await stored(text)).toEqual([expect.objectContaining({ sourceLabel: 'Grup WA Tim Infra' })]);
  await expect.poll(() => queuedCaptureCount(page)).toBe(0);
});

test('M5: shares made while offline are saved once the network returns, without a duplicate', async ({ page }) => {
  await completeSetup(page);
  await waitForServiceWorker(page);
  await cutServerOffFromWorker(page);
  const texts = ['Pertama saat offline', 'Kedua saat offline'];
  for (const text of texts) {
    await gotoSettled(page, '/');
    await waitForServiceWorker(page);
    await shareViaForm(page, { text });
    await expect(page).toHaveURL(/\/capture\/share\/queued\?cid=/);
  }
  expect(await inboxItems()).toEqual([]);
  expect(await queuedCaptureCount(page)).toBe(2);

  await reconnectWorker(page);
  // Opening the app asks the worker to send what is waiting.
  await gotoSettled(page, '/');
  await expect.poll(async () => (await inboxItems()).length).toBe(2);
  await expect.poll(() => queuedCaptureCount(page)).toBe(0);
  await gotoSettled(page, '/inbox');
  await expect(page.getByRole('list', { name: 'Daftar Inbox' }).getByRole('listitem')).toHaveCount(2);
  expect((await inboxItems()).map((item) => item.rawText).sort()).toEqual([...texts].sort());
});

test('M5: triage is atomic when the chosen page is in the Trash', async ({ page, context }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  const note = await createPageWithBody(page, { space: slug, title: 'Jadwal backup', body: 'Isi awal' });
  await gotoSettled(page, '/');
  await waitForServiceWorker(page);
  await shareViaForm(page, {
    text: 'Backup dipindah ke jam dua',
    files: [{ name: 'jadwal.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BYTES) }],
  });

  await gotoSettled(page, '/inbox');
  await itemActions(page).getByRole('button', { name: 'Tambahkan ke catatan' }).click();
  const picker = page.getByRole('dialog', { name: 'Tambahkan ke catatan' });
  await picker.getByRole('combobox', { name: 'Cari catatan tujuan' }).fill('Jadwal');
  await expect(picker.getByRole('option', { name: /Jadwal backup/ })).toHaveAttribute('aria-selected', 'true');

  // The page goes to the Trash after it was offered, before it is confirmed.
  const second = await context.newPage();
  await gotoSettled(second, note.url);
  await second.getByRole('button', { name: 'Opsi halaman' }).click();
  await second.getByRole('menuitem', { name: 'Pindahkan ke Trash' }).click();
  await expect(second.getByText('Halaman ini ada di Trash. Isinya hanya bisa dibaca.')).toBeVisible();
  await second.close();
  const versionBefore = await pageVersion(note.entityId);

  await picker.getByRole('button', { name: 'Tambahkan', exact: true }).click();
  await expect(page.getByText('Halaman ini ada di Trash', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Daftar Inbox' }).getByRole('listitem')).toHaveCount(1);
  expect(await inboxItems()).toEqual([expect.objectContaining({ status: 'new', files: 1 })]);
  expect(await attachmentIdsOf(note.entityId)).toEqual([]);
  expect(await pageVersion(note.entityId)).toBe(versionBefore);
});

import { expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { postShare } from './capture';
import { gotoSettled, reloadSettled } from './flows';
import { createPage, createSpace, menu } from './knowledge';
import { runNotificationWorker, standInForBlockedWorker, standInForPush } from './resurfacing';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/e2e-walk-through';
const SHARED = 'Rilis mundur ke pekan depan';

const rulesDialog = (page: Page) => page.getByRole('dialog', { name: 'Tampilkan catatan ini saat…' });

// A rule of each kind the dialog needs a field for, then a reminder that puts the other page on Hari ini.
async function driveRulesAndReminder(page: Page): Promise<{ sourceUrl: string; targetUrl: string; targetId: string }> {
  const { slug } = await createSpace(page, 'Jadwal');
  const target = await createPage(page, { space: slug, type: 'Catatan Kerja', title: 'Rencana rilis' });
  const source = await createPage(page, { space: slug, type: 'Catatan Kerja', title: 'Panduan rilis' });

  await menu(page, 'Tampilkan catatan ini saat…');
  const dialog = rulesDialog(page);
  await dialog.getByRole('radio', { name: 'Halaman' }).click();
  await dialog.getByRole('combobox', { name: 'Halaman' }).fill('Rencana');
  await dialog.getByRole('option', { name: /Rencana rilis/ }).click();
  await dialog.getByRole('button', { name: 'Tambah aturan' }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(1);
  await dialog.getByRole('radio', { name: 'Kata kunci' }).click();
  await dialog.getByRole('textbox', { name: 'Kata kunci' }).fill('pekan');
  await dialog.getByRole('button', { name: 'Tambah aturan' }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(2);
  await page.keyboard.press('Escape');

  await gotoSettled(page, target.url);
  await expect(page.getByRole('complementary', { name: 'Terkait' }).getByRole('link', { name: 'Panduan rilis' })).toBeVisible();
  await page.getByRole('button', { name: 'Ingatkan aku' }).click();
  await page.getByRole('menuitemradio', { name: 'Setiap hari' }).click();
  await expect(page.getByText('Pengingat disimpan.')).toBeVisible();
  return { sourceUrl: source.url, targetUrl: target.url, targetId: target.entityId };
}

// Reached by clicking, so the briefing is asked over HTTP and not rendered on the server.
async function driveToday(page: Page): Promise<void> {
  await page.getByRole('complementary', { name: 'Navigasi utama' }).getByRole('link', { name: /^Hari ini/ }).click();
  await page.getByRole('region', { name: 'Berikutnya' }).getByRole('button', { name: 'Sudah dibaca' }).click();
  await expect(page.getByRole('heading', { name: 'Semua beres hari ini.' })).toBeVisible();
}

async function driveInboxRule(page: Page): Promise<void> {
  const { id } = await postShare(page, { text: SHARED });
  await gotoSettled(page, `/inbox?item=${id}`);
  await expect(page.getByText('Aturan: kata kunci pekan')).toBeVisible();
}

async function driveNotificationSettings(page: Page, request: APIRequestContext): Promise<void> {
  // The test send is offered only once a worker has reported what it can send.
  await runNotificationWorker(request);
  await standInForPush(page, ENDPOINT);
  await standInForBlockedWorker(page);
  await gotoSettled(page, '/settings/notifications');

  await page.getByLabel('Jam digest').fill('08:15');
  await page.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText('Pengaturan notifikasi disimpan.')).toBeVisible();

  const enable = page.getByRole('button', { name: 'Aktifkan notifikasi di perangkat ini' });
  await enable.click();
  await expect(page.getByText('Notifikasi aktif di perangkat ini.')).toBeVisible();
  const sending = page.getByRole('region', { name: 'Kirim tes' });
  await sending.getByRole('button', { name: 'Kirim tes' }).click();
  await expect(sending.getByText(/Menunggu worker$/)).toBeVisible();
  await runNotificationWorker(request);
  await expect(sending.getByText(/Terkirim$/)).toBeVisible();

  // A reload forgets the stand-in subscription, so the listed device is now someone else's to remove.
  await reloadSettled(page);
  const devices = page.getByRole('region', { name: 'Perangkat terdaftar' });
  await devices.getByRole('button', { name: /^Hapus / }).click();
  await expect(devices).toContainText('Belum ada perangkat terdaftar.');

  await enable.click();
  await page.getByRole('button', { name: 'Matikan di perangkat ini' }).click();
  await expect(page.getByText('Notifikasi dimatikan di perangkat ini.')).toBeVisible();
}

// Calls every M6 server function once through the UI, so the security recorder sees each of them.
export async function driveResurfacingFlows(page: Page, request: APIRequestContext): Promise<void> {
  await gotoSettled(page, '/');
  const { sourceUrl, targetUrl, targetId } = await driveRulesAndReminder(page);
  await driveToday(page);

  // Loaded in place, as a full load would resolve the link on the server where nothing is recorded.
  await page.evaluate((path) => window.history.pushState({}, '', path), `/n/${targetId}`);
  await expect(page).toHaveURL(new RegExp(`${targetUrl}$`));

  await driveInboxRule(page);

  await gotoSettled(page, sourceUrl);
  await menu(page, 'Tampilkan catatan ini saat…');
  await rulesDialog(page).getByRole('button', { name: /^Hapus aturan: Saat teks/ }).click();
  await expect(rulesDialog(page).getByRole('listitem')).toHaveCount(1);
  await page.keyboard.press('Escape');

  await driveNotificationSettings(page, request);
}

import { createECDH, randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { resetAccount } from './helpers/db';
import { completeSetup, gotoSettled, reloadSettled } from './helpers/flows';

// The push service cannot run here and headless Chromium reports notifications as denied, so both are stood in for.
test.use({ serviceWorkers: 'allow' });

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/e2e-device-1';

test.beforeEach(async ({ page }) => {
  await resetAccount();
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  await page.addInitScript(
    ({ endpoint, p256dh, auth }) => {
      const decode = (value: string) =>
        Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0)).buffer;
      let current: unknown = null;
      Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
      Notification.requestPermission = () => Promise.resolve('granted');
      PushManager.prototype.getSubscription = () => Promise.resolve(current as PushSubscription | null);
      PushManager.prototype.subscribe = (options) => {
        current = {
          endpoint,
          options: { applicationServerKey: options?.applicationServerKey, userVisibleOnly: true },
          getKey: (name: string) => decode(name === 'p256dh' ? p256dh : auth),
          unsubscribe: () => {
            current = null;
            return Promise.resolve(true);
          },
        };
        return Promise.resolve(current as PushSubscription);
      };
    },
    { endpoint: ENDPOINT, p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  );
});

const group = (page: Page, name: string) => page.getByRole('region', { name });
const enable = (page: Page) => page.getByRole('button', { name: 'Aktifkan notifikasi di perangkat ini' });

const openSettings = async (page: Page) => {
  await gotoSettled(page, '/settings/notifications');
  await expect(page.getByRole('heading', { level: 1, name: 'Notifikasi' })).toBeVisible();
};

test('saves digest time, weekends, quiet hours and email address', async ({ page }) => {
  await completeSetup(page);
  await openSettings(page);
  const save = page.getByRole('button', { name: 'Simpan' });
  await expect(save).toBeDisabled();

  await page.getByLabel('Jam digest').fill('08:15');
  await page.getByRole('switch', { name: 'Lewati Sabtu dan Minggu' }).click();
  await page.getByLabel('Mulai').fill('23:00');
  await page.getByLabel('Selesai').fill('06:00');
  await expect(page.getByText('23.00 sampai 06.00 besoknya.', { exact: false })).toBeVisible();
  await page.getByLabel('Alamat email').fill('pemilik@example.com');
  await save.click();

  await expect(page.getByText('Pengaturan notifikasi disimpan.')).toBeVisible();
  await reloadSettled(page);
  await expect(page.getByLabel('Jam digest')).toHaveValue('08:15');
  await expect(page.getByRole('switch', { name: 'Lewati Sabtu dan Minggu' })).toBeChecked();
  await expect(page.getByLabel('Mulai')).toHaveValue('23:00');
  await expect(page.getByLabel('Selesai')).toHaveValue('06:00');
  await expect(page.getByLabel('Alamat email')).toHaveValue('pemilik@example.com');
});

test('enables notifications on this device and lists it', async ({ page }) => {
  await completeSetup(page);
  await openSettings(page);

  await enable(page).click();

  await expect(page.getByText('Notifikasi aktif di perangkat ini.')).toBeVisible();
  const devices = group(page, 'Perangkat terdaftar');
  await expect(devices).toContainText('Chrome di');
  await expect(devices).toContainText('Belum pernah terkirim');

  await devices.getByRole('button', { name: /^Hapus Chrome di/ }).click();
  await expect(devices).toContainText('Belum ada perangkat terdaftar.');
  await expect(enable(page)).toBeVisible();
});

test('Kirim tes waits for the worker and then shows Terkirim', async ({ page, request }) => {
  await completeSetup(page);
  // One round of the worker: it reports the channels it can send, which the screen reads.
  await request.post('/__test/notifications/run');
  await request.post('/__test/notifications/sent');
  await openSettings(page);
  await enable(page).click();
  await expect(page.getByText('Notifikasi aktif di perangkat ini.')).toBeVisible();
  const sending = group(page, 'Kirim tes');

  await sending.getByRole('button', { name: 'Kirim tes' }).click();
  await expect(sending.getByText(/^Chrome di .+ · Menunggu worker$/)).toBeVisible();
  await request.post('/__test/notifications/run');

  await expect(sending.getByText(/^Chrome di .+ · Terkirim$/)).toBeVisible();
  const sent = (await (await request.get('/__test/notifications/sent')).json()) as { title: string }[];
  expect(sent.map((message) => message.title)).toContain('Tes notifikasi');
  await expect(group(page, 'Perangkat terdaftar')).toContainText('Terakhir terkirim hari ini');
});

test('email cannot be turned on while the server has no SMTP', async ({ page }) => {
  await completeSetup(page);
  await openSettings(page);

  await expect(page.getByRole('switch', { name: 'Kirim digest lewat email' })).toBeDisabled();
  await expect(page.getByText('Worker belum berjalan, jadi status email belum diketahui.')).toBeVisible();
  // Nothing could ever go out before the worker has been seen.
  await expect(group(page, 'Kirim tes').getByRole('button', { name: 'Kirim tes' })).toBeDisabled();
});

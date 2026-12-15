import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { deliveryRows, insertPushDevice, insertSchedule, resetAccount, setNotificationSettings } from './helpers/db';
import { completeSetup, gotoSettled, reloadSettled } from './helpers/flows';
import { menu } from './helpers/knowledge';
import {
  createNotes,
  forgetSentNotifications,
  jakartaTime,
  runNotificationWorker,
  sentNotifications,
  serverDay,
  standInForPush,
} from './helpers/resurfacing';
import { keepingServerClock, setServerClock } from './helpers/totp';

test.use({ serviceWorkers: 'allow' });

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/e2e-device-1';

test.beforeEach(async ({ page }) => {
  await resetAccount();
  await standInForPush(page, ENDPOINT);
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

const enableHere = async (page: Page) => {
  await openSettings(page);
  await enable(page).click();
  await expect(page.getByText('Notifikasi aktif di perangkat ini.')).toBeVisible();
};

const runAt = async (request: APIRequestContext, day: string, time: string) => {
  await setServerClock(request, jakartaTime(day, time));
  await runNotificationWorker(request);
};

test('M6: the digest arrives once at 07:30 across a day of worker runs', async ({ page, request }) => {
  await completeSetup(page);
  const [note] = await createNotes(page, ['Aturan harian']);
  if (!note) throw new Error('a note was expected');
  await enableHere(page);
  await insertPushDevice('https://fcm.googleapis.com/fcm/send/e2e-device-2');
  // The default rhythm, pinned so the test does not depend on which weekday the server clock is on.
  await setNotificationSettings({ skipWeekends: false });

  await keepingServerClock(request, async () => {
    const day = await serverDay(request, 1);
    await insertSchedule({ entityId: note.entityId, mode: 'daily', dueOn: day });
    await forgetSentNotifications(request);

    await runAt(request, day, '07:29');
    expect(await sentNotifications(request)).toEqual([]);

    for (const time of ['07:30', '08:00', '23:59']) {
      await runAt(request, day, time);
      const sent = await sentNotifications(request);
      expect(sent.map(({ title, body, url }) => ({ title, body, url })), time).toEqual(
        Array.from({ length: 2 }, () => ({ title: 'Hari ini', body: '1 wajib dibaca', url: '/' })),
      );
      expect(new Set(sent.map((message) => message.targetId)).size, time).toBe(2);
    }
    const rows = await deliveryRows('digest');
    expect(new Set(rows.map((row) => row.itemKey))).toEqual(new Set([`digest:${day}`]));
    expect(rows.map((row) => row.status)).toEqual(['sent', 'sent']);
  });
});

test('M6: a timed reminder inside quiet hours arrives when they end', async ({ page, request }) => {
  await completeSetup(page);
  const [note] = await createNotes(page, ['Perpanjang domain']);
  if (!note) throw new Error('a note was expected');
  await enableHere(page);
  await setNotificationSettings({ quietStart: '22:00', quietEnd: '07:00' });

  await keepingServerClock(request, async () => {
    const day = await serverDay(request, 1);
    const next = await serverDay(request, 2);
    await setServerClock(request, jakartaTime(day, '10:00'));
    await gotoSettled(page, note.url);
    await page.getByRole('button', { name: 'Ingatkan aku' }).click();
    await page.getByRole('menuitemradio', { name: 'Sekali pada…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Ingatkan sekali pada' });
    await dialog.getByLabel('Tanggal').fill(day);
    await dialog.getByLabel('Jam (opsional)').fill('23:00');
    await dialog.getByRole('button', { name: 'Simpan' }).click();
    await expect(dialog).toBeHidden();
    await forgetSentNotifications(request);

    for (const [on, time] of [[day, '22:59'], [day, '23:00'], [next, '06:59']] as const) {
      await runAt(request, on, time);
      expect(await sentNotifications(request), `${on} ${time}`).toEqual([]);
    }
    await runAt(request, next, '07:00');

    const sent = await sentNotifications(request);
    expect(sent.map(({ title, body, url }) => ({ title, body, url }))).toEqual([
      { title: 'Pengingat', body: '1 catatan menunggu', url: `/n/${note.entityId}` },
    ]);
    expect((await deliveryRows('reminder')).map((row) => row.status)).toEqual(['sent']);
  });
});

test('M6: a notification link opens its page after the session check', async ({ page, browser }) => {
  await completeSetup(page);
  const [note] = await createNotes(page, ['Deploy ke production']);
  if (!note) throw new Error('a note was expected');

  // Without a session the link names nothing: it leads to the sign-in screen.
  const visitor = await browser.newContext();
  try {
    const anonymous = await visitor.newPage();
    await anonymous.goto(`/n/${note.entityId}`);
    await expect(anonymous).toHaveURL(/\/login/);
    await expect(anonymous.getByText('Deploy ke production')).toHaveCount(0);
  } finally {
    await visitor.close();
  }

  await gotoSettled(page, `/n/${note.entityId}`);
  await expect(page).toHaveURL(new RegExp(`/s/kerja/p/${note.entityId}$`));
  await expect(page.getByRole('textbox', { name: 'Judul' })).toHaveValue('Deploy ke production');

  await menu(page, 'Pindahkan ke Trash');
  await expect(page.getByText('Halaman ini ada di Trash. Isinya hanya bisa dibaca.')).toBeVisible();
  await gotoSettled(page, `/n/${note.entityId}`);
  await expect(page.getByRole('heading', { name: 'Halaman tidak ditemukan' })).toBeVisible();
});

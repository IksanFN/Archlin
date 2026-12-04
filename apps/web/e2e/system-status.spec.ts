import { expect, test } from '@playwright/test';
import type { Request } from '@playwright/test';
import { applyTheme, expectNoA11yViolations } from './helpers/a11y';
import { insertBackupRun, insertBlockedDelivery, resetAccount, setEmbeddingFailed, setWorkerHeartbeat } from './helpers/db';
import { completeSetup, gotoSettled } from './helpers/flows';
import { createSpace } from './helpers/knowledge';
import { createPageWithBody } from './helpers/search';
import { serverNow } from './helpers/totp';

test.beforeEach(async () => {
  await resetAccount();
});

test('shows a worker that was never seen, then a running one', async ({ page, request }) => {
  await completeSetup(page);
  await gotoSettled(page, '/settings/system');
  await expect(page.getByRole('heading', { level: 1, name: 'Status sistem' })).toBeVisible();
  await expect(page.getByText('Belum pernah terlihat. Jalankan worker.')).toBeVisible();
  await expect(page.getByText('Model pencarian makna')).toHaveCount(0);

  // Fresh install has zero documents: coverage is unknown, not 0%.
  const searchSection = page.getByRole('region', { name: 'Pencarian' });
  const coverageBar = searchSection.getByRole('progressbar', { name: 'Cakupan pencarian makna' });
  await expect(coverageBar).not.toHaveAttribute('aria-valuenow');
  await expect(coverageBar).toHaveAttribute('aria-valuetext', 'Belum ada dokumen');
  await expect(searchSection.getByText('-', { exact: true })).toBeVisible();
  await expect(searchSection.getByText('0%', { exact: true })).toHaveCount(0);

  const now = await serverNow(request);
  await setWorkerHeartbeat({ secondsAgo: 5, embedding: 'ready', now });
  await page.getByRole('button', { name: 'Muat ulang' }).click();
  await expect(page.getByText(/^Berjalan · terakhir terlihat/)).toBeVisible();
  await expect(page.getByText('Model pencarian makna')).toBeVisible();

  await setWorkerHeartbeat({ secondsAgo: 180, embedding: 'ready', now });
  await page.getByRole('button', { name: 'Muat ulang' }).click();
  await expect(page.getByText(/^Tidak terlihat sejak 3 menit lalu\. Periksa container worker\.$/)).toBeVisible();
  // The last heartbeat said ready, but a stale worker may have lost its model since.
  const worker = page.getByRole('region', { name: 'Worker' });
  await expect(worker.getByText('Tidak diketahui', { exact: true })).toBeVisible();
  await expect(worker.getByText('Siap', { exact: true })).toHaveCount(0);
});

test('a failed job can be retried and another dismissed', async ({ page, request }) => {
  await completeSetup(page);
  const now = await serverNow(request);
  await insertBlockedDelivery({ handlerId: 'kb.deliveryAlpha', errorCode: 'send_failed', attempts: 10, secondsAgo: 3600, now });
  await insertBlockedDelivery({ handlerId: 'kb.deliveryBeta', errorCode: 'max_attempts', attempts: 10, secondsAgo: 7200, now });

  await gotoSettled(page, '/settings/system');
  const section = page.getByRole('region', { name: 'Job gagal' });
  await expect(section.getByRole('button', { name: 'Coba lagi semua' })).toBeVisible();
  await expect(section.getByText('kb.deliveryAlpha')).toBeVisible();
  await expect(section.getByText('kb.deliveryBeta')).toBeVisible();

  // `max_attempts` states the count once instead of repeating "10 percobaan".
  const betaRow = section.getByRole('listitem').filter({ hasText: 'kb.deliveryBeta' });
  await expect(betaRow.getByText('Gagal setelah 10 percobaan · 2 jam lalu')).toBeVisible();

  const alphaRow = section.getByRole('listitem').filter({ hasText: 'kb.deliveryAlpha' });
  await alphaRow.getByRole('button', { name: 'Coba lagi' }).click();
  await expect(section.getByText('kb.deliveryAlpha')).toHaveCount(0);
  await expect(section.getByRole('button', { name: 'Coba lagi semua' })).toHaveCount(0);
  await expect(betaRow.getByRole('button', { name: 'Coba lagi' })).toBeFocused();

  await betaRow.getByRole('button', { name: 'Abaikan' }).click();
  await expect(section.getByText('Tidak ada job gagal.')).toBeVisible();
  await expect(section.getByRole('heading', { level: 2 })).toBeFocused();
});

test('retry all confirms how many jobs it queued', async ({ page, request }) => {
  await completeSetup(page);
  const now = await serverNow(request);
  await insertBlockedDelivery({ handlerId: 'kb.deliveryAlpha', errorCode: 'send_failed', attempts: 10, secondsAgo: 3600, now });
  await insertBlockedDelivery({ handlerId: 'kb.deliveryBeta', errorCode: 'max_attempts', attempts: 10, secondsAgo: 7200, now });

  await gotoSettled(page, '/settings/system');
  const section = page.getByRole('region', { name: 'Job gagal' });
  await section.getByRole('button', { name: 'Coba lagi semua' }).click();
  await expect(page.getByText('2 job dijadwalkan ulang')).toBeVisible();
  await expect(section.getByText('Tidak ada job gagal.')).toBeVisible();
});

test('reindex all asks first and then queues the notes', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Catatan satu', body: 'isi catatan pertama' });
  await createPageWithBody(page, { space: slug, title: 'Catatan dua', body: 'isi catatan kedua' });

  await gotoSettled(page, '/settings/system');
  const searchSection = page.getByRole('region', { name: 'Pencarian' });
  const reindexButton = searchSection.getByRole('button', { name: 'Re-index semua' });
  await expect(searchSection.getByText('Dokumen')).toBeVisible();

  const serverFnCalls: string[] = [];
  const onRequest = (req: Request) => {
    if (req.url().includes('/_serverFn/')) serverFnCalls.push(req.url());
  };
  page.on('request', onRequest);
  try {
    await reindexButton.click();
    const dialog = page.getByRole('dialog', { name: 'Re-index semua catatan?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Batal' }).click();
    await expect(dialog).toBeHidden();
    await expect(reindexButton).toBeFocused();
    expect(serverFnCalls).toEqual([]);

    await reindexButton.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(reindexButton).toBeFocused();
    expect(serverFnCalls).toEqual([]);

    await reindexButton.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Re-index' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('2 catatan dijadwalkan ulang')).toBeVisible();
    expect(serverFnCalls.length).toBeGreaterThanOrEqual(1);
  } finally {
    page.off('request', onRequest);
  }
});

test('the status page has no axe violations and works at 390 wide', async ({ page, request }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  const note = await createPageWithBody(page, { space: slug, title: 'Kontrak maintenance PT Sinar Data', body: 'detail kontrak' });
  const now = await serverNow(request);
  await setWorkerHeartbeat({ secondsAgo: 180, embedding: 'ready', now });
  await setEmbeddingFailed(note.entityId, { attempts: 3, secondsAgo: 7200, now });
  await insertBlockedDelivery({ handlerId: 'kb.attachmentExtraction', errorCode: 'send_failed', attempts: 10, secondsAgo: 86_400, now });
  await insertBackupRun({ secondsAgo: 7 * 3600, sizeBytes: 222_717_542, now });

  for (const theme of ['light', 'dark'] as const) {
    await applyTheme(page, theme);
    await gotoSettled(page, '/settings/system');
    await expect(page.getByRole('heading', { level: 1, name: 'Status sistem' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Job gagal' }).getByText('Kontrak maintenance PT Sinar Data')).toBeVisible();
    await expectNoA11yViolations(page);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { level: 1, name: 'Status sistem' })).toBeVisible();
  const overflow = await page.evaluate(() => {
    const scroller = document.scrollingElement;
    return scroller === null ? 0 : scroller.scrollWidth - window.innerWidth;
  });
  expect(overflow, `status page scrolls ${overflow}px sideways at 390px`).toBeLessThanOrEqual(0);
  await expectNoA11yViolations(page);
});

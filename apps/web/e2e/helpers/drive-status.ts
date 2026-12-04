import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { firstSearchableEntity, insertBlockedDelivery, setEmbeddingFailed } from './db';
import { gotoSettled } from './flows';

// Walks Status sistem once so the security recorder sees systemStatusFn, retryDeliveryFn, dismissDeliveryFn,
// retryEmbeddingFn, retryAllFailuresFn and reindexAllFn.
export async function driveStatusFlows(page: Page): Promise<void> {
  const target = await firstSearchableEntity();
  await insertBlockedDelivery({ handlerId: 'kb.deliveryRetry', errorCode: 'send_failed', attempts: 10 });
  await insertBlockedDelivery({ handlerId: 'kb.deliveryDismiss', errorCode: 'max_attempts', attempts: 10 });
  await insertBlockedDelivery({ handlerId: 'kb.deliveryBulkOne', errorCode: 'unknown_handler', attempts: 2 });
  await insertBlockedDelivery({ handlerId: 'kb.deliveryBulkTwo', errorCode: 'invalid_payload', attempts: 1 });
  await setEmbeddingFailed(target.entityId, { attempts: 3 });

  await gotoSettled(page, '/settings/system');
  await expect(page.getByRole('heading', { level: 1, name: 'Status sistem' })).toBeVisible();

  const failures = page.getByRole('region', { name: 'Job gagal' });
  await failures.getByRole('listitem').filter({ hasText: 'kb.deliveryRetry' }).getByRole('button', { name: 'Coba lagi' }).click();
  await expect(failures.getByText('kb.deliveryRetry')).toHaveCount(0);

  await failures.getByRole('listitem').filter({ hasText: 'kb.deliveryDismiss' }).getByRole('button', { name: 'Abaikan' }).click();
  await expect(failures.getByText('kb.deliveryDismiss')).toHaveCount(0);

  await failures.getByRole('listitem').filter({ hasText: target.title }).getByRole('button', { name: 'Coba lagi' }).click();
  await expect(failures.getByText(target.title)).toHaveCount(0);

  await failures.getByRole('button', { name: 'Coba lagi semua' }).click();
  await expect(failures.getByText('Tidak ada job gagal.')).toBeVisible();

  await page.getByRole('button', { name: 'Re-index semua' }).click();
  const dialog = page.getByRole('dialog', { name: 'Re-index semua catatan?' });
  await dialog.getByRole('button', { name: 'Re-index' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/\d+ catatan dijadwalkan ulang/)).toBeVisible();
}

import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

// Walks Spotlight once so the security recorder sees searchScopesFn, searchFn, recordSearchFn and clearSearchHistoryFn.
export async function driveSearchFlows(page: Page): Promise<void> {
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Cari catatan' });
  await expect(input).toBeFocused();

  await input.fill('Tujuan');
  const hit = page.getByRole('option', { name: /^Tujuan tautan/ });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Tujuan tautan' })).toBeVisible();

  await page.keyboard.press('Control+k');
  await expect(page.getByRole('option', { name: 'Tujuan', exact: true })).toBeVisible();
  const clearButton = page.getByRole('button', { name: 'Hapus riwayat' });
  await clearButton.click();
  await expect(clearButton).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(input).toBeHidden();
}

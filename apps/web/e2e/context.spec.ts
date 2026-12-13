import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { postShare } from './helpers/capture';
import { insertTrigger, resetAccount } from './helpers/db';
import { completeSetup, gotoSettled } from './helpers/flows';
import { insertWikiLink, waitSaved } from './helpers/knowledge';
import { createNotes } from './helpers/resurfacing';

test.beforeEach(async () => {
  await resetAccount();
});

const related = (page: Page) => page.getByRole('complementary', { name: 'Terkait' });
const warnings = (page: Page) => page.getByRole('region', { name: 'Peringatan dari aturan' });

test('a linked page and a page linking here are listed in Terkait with their reasons', async ({ page }) => {
  await completeSetup(page);
  const [deploy, checklist] = await createNotes(page, ['Deploy ke production', 'Checklist migrasi']);
  if (!deploy || !checklist) throw new Error('two notes were expected');
  await insertWikiLink(page, 'Deploy', 'Deploy ke production');
  await waitSaved(page);

  await gotoSettled(page, deploy.url);
  const linking = related(page).getByRole('listitem').filter({ hasText: 'Checklist migrasi' });
  await expect(linking).toContainText('Menautkan ke sini');
  await expect(page.getByRole('button', { name: 'Terkait · 1' })).toHaveAttribute('aria-pressed', 'true');

  await gotoSettled(page, checklist.url);
  await expect(related(page).getByRole('listitem').filter({ hasText: 'Deploy ke production' })).toContainText(
    'Ditautkan dari sini',
  );

  // The choice to hide it survives a reload.
  await page.getByRole('button', { name: 'Terkait · 1' }).click();
  await expect(related(page)).toBeHidden();
  await gotoSettled(page, checklist.url);
  await expect(page.getByRole('button', { name: 'Terkait · 1' })).toHaveAttribute('aria-pressed', 'false');
  await expect(related(page)).toBeHidden();
});

test('Terkait refreshes about three seconds after a save that adds a link', async ({ page }) => {
  await completeSetup(page);
  await createNotes(page, ['Rollback Postgres', 'Catatan kosong']);
  await expect(related(page).getByText('Belum ada catatan terkait.')).toBeVisible();

  await insertWikiLink(page, 'Rollback', 'Rollback Postgres');
  await waitSaved(page);

  await expect(related(page).getByRole('link', { name: 'Rollback Postgres' })).toBeVisible({ timeout: 10_000 });
});

test('a keyword warning rule shows a banner on the Inbox item that mentions it', async ({ page }) => {
  await completeSetup(page);
  const [freeze, runbook] = await createNotes(page, ['Freeze rilis akhir tahun', 'Runbook backup']);
  if (!freeze || !runbook) throw new Error('two notes were expected');
  await insertTrigger(freeze.entityId, { type: 'keyword', value: 'deploy', severity: 'warning', message: 'Wajib baca sebelum deploy.' });
  await insertTrigger(runbook.entityId, { type: 'keyword', value: 'backup' });
  await gotoSettled(page, '/');
  await postShare(page, { text: 'Backup harian selesai sebelum deploy malam ini' });

  await gotoSettled(page, '/inbox');
  await page.getByRole('link', { name: /Backup harian selesai/ }).click();

  await expect(warnings(page)).toContainText('Baca sebelum melanjutkan: Freeze rilis akhir tahun. Wajib baca sebelum deploy.');
  await expect(warnings(page)).not.toContainText('Runbook backup');
  const suggestions = page.getByRole('region', { name: 'Mungkin sudah ada catatannya' });
  const match = suggestions.getByRole('listitem').filter({ hasText: 'Aturan: kata kunci backup' });
  await match.getByRole('button', { name: 'Tambahkan ke sini' }).click();
  await expect(page.getByText('Ditambahkan ke “Runbook backup”.')).toBeVisible();
});

test('a long backlink title does not widen the page', async ({ page }) => {
  await completeSetup(page);
  const [target] = await createNotes(page, ['Tujuan', `Panjang${'x'.repeat(240)}`]);
  if (!target) throw new Error('a target note was expected');
  await insertWikiLink(page, 'Tujuan', 'Tujuan');
  await waitSaved(page);

  await gotoSettled(page, target.url);

  await expect(page.getByRole('region', { name: 'Disebut di' }).getByRole('link')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

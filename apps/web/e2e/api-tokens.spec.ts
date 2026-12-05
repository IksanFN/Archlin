import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { createApiToken } from './helpers/capture';
import { inboxItems, insertApiTokens, resetAccount } from './helpers/db';
import { completeSetup, gotoSettled, signIn } from './helpers/flows';
import { expectNoSidewaysScroll } from './helpers/layout';

test.beforeEach(async () => {
  await resetAccount();
});

const capture = (request: APIRequestContext, token: string) =>
  request.post('/api/capture', { headers: { authorization: `Bearer ${token}` }, data: { text: 'Halo dari Shortcut' } });

test('creating a token shows it once, and the token can capture', async ({ page, request }) => {
  await completeSetup(page);
  const token = await createApiToken(page, 'Shortcut iPhone');
  expect(token.length).toBeGreaterThan(20);
  expect((await capture(request, token)).status()).toBe(201);
  expect(await inboxItems()).toEqual([expect.objectContaining({ sourceAdapter: 'api', rawText: 'Halo dari Shortcut' })]);

  // Neither a stray Escape nor a click outside throws the only copy away.
  const shown = page.getByRole('dialog', { name: 'Salin token sekarang' });
  await page.keyboard.press('Escape');
  await page.mouse.click(8, 8);
  await expect(shown).toBeVisible();
  await shown.getByRole('button', { name: 'Selesai' }).click();
  await expect(page.getByText(token)).toHaveCount(0);
  await expect(page.getByText('Shortcut iPhone')).toBeVisible();
});

test('a revoked token gets 401', async ({ page, request }) => {
  await completeSetup(page);
  const token = await createApiToken(page, 'Skrip backup');
  await page.getByRole('button', { name: 'Selesai' }).click();
  await page.getByRole('button', { name: 'Cabut' }).click();
  const confirm = page.getByRole('dialog', { name: 'Cabut “Skrip backup”?' });
  await confirm.getByRole('button', { name: 'Cabut' }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText('Dicabut', { exact: true })).toBeVisible();
  expect((await capture(request, token)).status()).toBe(401);
});

test('a token name without break points wraps inside the revoke dialog', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await completeSetup(page);
  await createApiToken(page, 'N'.repeat(80));
  await page.getByRole('button', { name: 'Selesai' }).click();
  await page.getByRole('button', { name: 'Cabut' }).click();
  await expectNoSidewaysScroll(page.getByRole('dialog'), 'revoke dialog');
});

// A revoke that quietly does nothing would leave the owner believing a leaked token is dead.
test('a session that ended on this screen sends revoke and create to sign-in', async ({ page }) => {
  await completeSetup(page);
  await createApiToken(page, 'Skrip bocor');
  await page.getByRole('button', { name: 'Selesai' }).click();
  await page.getByRole('button', { name: 'Cabut' }).click();
  await page.context().clearCookies();
  await page.getByRole('dialog', { name: 'Cabut “Skrip bocor”?' }).getByRole('button', { name: 'Cabut' }).click();
  await expect(page).toHaveURL(/login/);

  await signIn(page);
  await gotoSettled(page, '/settings/api-tokens');
  await page.getByRole('button', { name: 'Buat token' }).click();
  const dialog = page.getByRole('dialog', { name: 'Buat token' });
  await dialog.getByLabel('Nama token').fill('Skrip baru');
  await page.context().clearCookies();
  await dialog.getByRole('button', { name: 'Buat token' }).click();
  await expect(page).toHaveURL(/login/);
});

test('security events list the token creation and revocation', async ({ page }) => {
  await completeSetup(page);
  await createApiToken(page, 'Skrip monitor');
  await page.getByRole('button', { name: 'Selesai' }).click();
  await page.getByRole('button', { name: 'Cabut' }).click();
  await page.getByRole('dialog', { name: 'Cabut “Skrip monitor”?' }).getByRole('button', { name: 'Cabut' }).click();
  await gotoSettled(page, '/settings/security');
  await expect(page.getByText('Token API dibuat')).toBeVisible();
  await expect(page.getByText('Token API dicabut')).toBeVisible();
});

test('twenty active tokens turn the create button off and say why', async ({ page }) => {
  await completeSetup(page);
  await insertApiTokens(20);
  await gotoSettled(page, '/settings/api-tokens');
  await expect(page.getByRole('button', { name: 'Buat token' })).toBeDisabled();
  await expect(page.getByText('Maksimal 20 token aktif. Cabut yang tidak dipakai dulu.')).toBeVisible();
});

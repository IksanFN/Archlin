import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { inboxItems, insertApiTokens, resetAccount } from './helpers/db';
import { completeSetup, confirmIdentityIfAsked, gotoSettled } from './helpers/flows';

test.beforeEach(async () => {
  await resetAccount();
});

const createDialog = (page: Page) => page.getByRole('dialog', { name: 'Buat token' });

async function createToken(page: Page, name: string): Promise<string> {
  await gotoSettled(page, '/settings/api-tokens');
  await page.getByRole('button', { name: 'Buat token' }).click();
  await createDialog(page).getByLabel('Nama token').fill(name);
  await createDialog(page).getByRole('button', { name: 'Buat token' }).click();
  await confirmIdentityIfAsked(page);
  return (await page.getByTestId('created-token').innerText()).trim();
}

const capture = (request: APIRequestContext, token: string) =>
  request.post('/api/capture', { headers: { authorization: `Bearer ${token}` }, data: { text: 'Halo dari Shortcut' } });

test('creating a token shows it once, and the token can capture', async ({ page, request }) => {
  await completeSetup(page);
  const token = await createToken(page, 'Shortcut iPhone');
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
  const token = await createToken(page, 'Skrip backup');
  await page.getByRole('button', { name: 'Selesai' }).click();
  await page.getByRole('button', { name: 'Cabut' }).click();
  const confirm = page.getByRole('dialog', { name: 'Cabut “Skrip backup”?' });
  await confirm.getByRole('button', { name: 'Cabut' }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText('Dicabut', { exact: true })).toBeVisible();
  expect((await capture(request, token)).status()).toBe(401);
});

test('security events list the token creation and revocation', async ({ page }) => {
  await completeSetup(page);
  await createToken(page, 'Skrip monitor');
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

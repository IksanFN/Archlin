import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { expectNoA11yViolations } from './helpers/a11y';
import { resetAccount } from './helpers/db';
import { completeSetup, reloadSettled } from './helpers/flows';
import { createSpace } from './helpers/knowledge';
import { createPageWithBody, setEmbeddingAvailable } from './helpers/search';

test.beforeEach(async () => {
  await resetAccount();
});

// TanStack Start serializes server-function POST bodies as a seroval tree where object keys live in p.k and values in p.v.
function extractSearchQuery(body: string | null): string | null {
  if (body === null || body === '') return null;
  let root: unknown;
  try {
    root = JSON.parse(body);
  } catch {
    return null;
  }
  const visit = (node: unknown): string | null => {
    if (typeof node !== 'object' || node === null) return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = visit(item);
        if (found !== null) return found;
      }
      return null;
    }
    const record = node as Record<string, unknown>;
    const p = record.p as { k?: unknown; v?: unknown } | undefined;
    if (p !== undefined && Array.isArray(p.k) && Array.isArray(p.v) && p.k.includes('q') && p.k.includes('scope')) {
      const index = p.k.indexOf('q');
      const value = p.v[index] as { s?: unknown } | undefined;
      if (typeof value?.s === 'string') return value.s;
    }
    if (typeof record.q === 'string' && 'scope' in record) return record.q;
    for (const child of Object.values(record)) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(root);
}

async function applyTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((chosen) => window.localStorage.setItem('archlin.theme', chosen), theme);
  await reloadSettled(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.waitForLoadState('networkidle');
}

test('ctrl+k opens spotlight, arrows move, enter opens the page and records the query', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  const firstTitle = 'Rotasi sertifikat TLS';
  const secondTitle = 'Rotasi kunci API';
  await createPageWithBody(page, { space: slug, title: firstTitle, body: 'pasang rantai intermediate' });
  await createPageWithBody(page, { space: slug, title: secondTitle, body: 'jadwalkan ulang tiap kuartal' });

  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Cari catatan' });
  await expect(input).toBeFocused();

  await input.fill('rotasi');
  const options = page.getByRole('listbox').getByRole('option');
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');

  await input.fill('rotasi sert');
  const tlsOption = page.getByRole('option', { name: new RegExp(firstTitle) });
  await expect(tlsOption).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: firstTitle })).toBeVisible();

  await page.keyboard.press('Control+k');
  await expect(page.getByRole('option', { name: 'rotasi sert', exact: true })).toBeVisible();
});

test('the sidebar item and escape open and close spotlight and focus returns', async ({ page }) => {
  await completeSetup(page);
  const navButton = page.getByRole('complementary', { name: 'Navigasi utama' }).getByRole('button', { name: /Cari/ });
  await navButton.click();

  const input = page.getByRole('combobox', { name: 'Cari catatan' });
  await expect(input).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(input).toBeHidden();
  await expect(navButton).toBeFocused();
});

test('a slow old answer never replaces a newer one', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Rotasi kunci API', body: 'cadangan rahasia layanan' });
  await createPageWithBody(page, { space: slug, title: 'Sertifikat TLS internal', body: 'pasang rantai intermediate' });

  let releaseSlow: () => void = () => undefined;
  const slowReleased = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  let delayedFirst = false;

  await page.route('**/_serverFn/*', async (route) => {
    const query = extractSearchQuery(route.request().postData());
    if (query === 'rot') {
      delayedFirst = true;
      await slowReleased;
    }
    await route.continue();
  });

  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Cari catatan' });
  await expect(input).toBeFocused();

  await input.fill('rot');
  await expect.poll(() => delayedFirst).toBe(true);

  await input.fill('sertifikat');
  const tlsOption = page.getByRole('option', { name: /Sertifikat TLS internal/ });
  await expect(tlsOption).toBeVisible();
  await expect(page.getByRole('option', { name: /Rotasi kunci API/ })).toHaveCount(0);

  releaseSlow();
  await page.waitForTimeout(300);
  await expect(tlsOption).toBeVisible();
  await expect(page.getByRole('option', { name: /Rotasi kunci API/ })).toHaveCount(0);
});

test('a command opens trash', async ({ page }) => {
  await completeSetup(page);
  await expect(page.getByRole('button', { name: 'Cari' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Cari catatan' });
  await expect(input).toBeFocused();
  await input.fill('sampah');
  const trashOption = page.getByRole('option', { name: 'Buka Trash' });
  await expect(trashOption).toBeVisible();
  await trashOption.click();
  await expect(page).toHaveURL(/\/settings\/trash$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Trash' })).toBeVisible();
});

test('degraded semantic search shows the marker', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Catatan jaringan', body: 'konfigurasi proxy internal' });

  await setEmbeddingAvailable(page, false);
  try {
    await page.keyboard.press('Control+k');
    const input = page.getByRole('combobox', { name: 'Cari catatan' });
    await input.fill('jaringan');
    await expect(page.getByText('Pencarian makna sedang tidak tersedia. Hasil memakai kata saja.')).toBeVisible();
    await expect(page.getByRole('option', { name: /Catatan jaringan/ })).toBeVisible();
  } finally {
    await setEmbeddingAvailable(page, true);
  }
});

test('spotlight has no axe violations in empty and results states', async ({ page }) => {
  test.setTimeout(90_000);
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Rotasi sertifikat TLS', body: 'pasang rantai intermediate' });
  await createPageWithBody(page, { space: slug, title: 'Rotasi kunci API', body: 'jadwalkan ulang tiap kuartal' });

  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Cari catatan' });
  await input.fill('rotasi sert');
  await expect(page.getByRole('option', { name: /Rotasi sertifikat TLS/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Rotasi sertifikat TLS' })).toBeVisible();

  for (const theme of ['light', 'dark'] as const) {
    await applyTheme(page, theme);
    // The sidebar tree loads in a client effect, so its space link proves React has hydrated and attached the shortcut listener.
    await expect(page.getByRole('tree', { name: 'Halaman dan space' }).getByRole('link', { name: 'Kerja', exact: true })).toBeVisible();
    await page.keyboard.press('Control+k');
    const combobox = page.getByRole('combobox', { name: 'Cari catatan' });
    await expect(combobox).toBeFocused();
    await expect(page.getByRole('option', { name: 'rotasi sert', exact: true })).toBeVisible();
    await expectNoA11yViolations(page);

    await combobox.fill('rotasi');
    await expect(page.getByRole('option', { name: /Rotasi sertifikat TLS/ })).toBeVisible();
    await expectNoA11yViolations(page);

    await page.keyboard.press('Escape');
    await expect(combobox).toBeHidden();
  }
});

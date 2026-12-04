import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { applyTheme, expectNoA11yViolations } from './helpers/a11y';
import { resetAccount } from './helpers/db';
import { filePayload } from './helpers/files';
import { completeSetup, gotoSettled } from './helpers/flows';
import { createPage, createSpace, menu } from './helpers/knowledge';
import {
  createPageWithBody,
  createRunbook,
  embedPending,
  searchQueryOf,
  setEmbeddingAvailable,
  tagCurrentPage,
  waitForModelReady,
} from './helpers/search';

test.beforeEach(async () => {
  await resetAccount();
});

const queryField = (page: Page) => page.getByRole('searchbox', { name: 'Cari catatan' });
const articles = (page: Page) => page.getByRole('article');

test('a query without the note words finds it as a semantic match', async ({ page }) => {
  test.setTimeout(180_000);
  await completeSetup(page);
  await waitForModelReady(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createRunbook(page, {
    space: slug,
    title: 'Rollback Postgres 16 setelah migrasi gagal',
    summary: 'Mengembalikan database ke snapshot sebelum migrasi.',
    body: 'Hentikan web dan worker, pulihkan snapshot volume, jalankan pg_restore.',
  });
  await embedPending(page);
  await gotoSettled(page, '/search?q=' + encodeURIComponent('cara balikin db kalau migrasi gagal'));
  const top = articles(page).first();
  await expect(top).toContainText('Rollback Postgres 16 setelah migrasi gagal');
  await expect(top).toContainText('Cocok secara makna');
});

test('typing updates the url after a pause and enter opens the top result and records the query', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Rotasi sertifikat TLS', body: 'pasang rantai intermediate' });
  await createPageWithBody(page, { space: slug, title: 'Rotasi kunci API', body: 'jadwalkan ulang tiap kuartal' });

  const asked: string[] = [];
  page.on('request', (request) => {
    const q = searchQueryOf(request.postData());
    if (q !== null) asked.push(q);
  });

  await gotoSettled(page, '/search');
  await expect(page.getByRole('heading', { level: 1, name: 'Cari' })).toBeAttached();
  await queryField(page).fill('rotasi sert');
  await expect(page).toHaveURL(/[?&]q=rotasi(\+|%20)sert/);
  // Fuzzy and semantic matching also lists the other rotation note, so the order is what the query decides.
  await expect(articles(page).first()).toContainText('Rotasi sertifikat TLS');
  await expect(articles(page).first()).toContainText('↵ buka');
  // One answer per query: a url that settles must not trigger the search a second time.
  expect(asked.filter((q) => q === 'rotasi sert')).toHaveLength(1);
  await queryField(page).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Rotasi sertifikat TLS' })).toBeVisible();

  await gotoSettled(page, '/search');
  await expect(page.getByRole('heading', { name: 'Pencarian terakhir' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Terakhir dilihat' })).toBeVisible();
  await page.getByRole('button', { name: 'rotasi sert', exact: true }).click();
  await expect(queryField(page)).toHaveValue('rotasi sert');
  await expect(articles(page).first()).toContainText('Rotasi sertifikat TLS');
});

test('filters narrow results, clear filter restores them, and the url keeps them', async ({ page }) => {
  test.setTimeout(120_000);
  await completeSetup(page);
  const kerja = await createSpace(page, 'Kerja');
  const rumah = await createSpace(page, 'Rumah');
  await createPageWithBody(page, { space: kerja.slug, title: 'Gerbang jaringan kantor', body: 'router utama lantai dua' });
  await tagCurrentPage(page, 'jaringan');
  await createPageWithBody(page, { space: rumah.slug, title: 'Gerbang jaringan rumah', body: 'modem di ruang tamu' });

  await gotoSettled(page, '/search?q=gerbang');
  await expect(articles(page)).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Hapus filter' })).toHaveCount(0);

  const main = page.getByRole('main');
  await main.getByLabel('Space', { exact: true }).selectOption({ label: 'Kerja' });
  await expect(page).toHaveURL(/[?&]space=/);
  await expect(articles(page)).toHaveCount(1);
  await expect(articles(page).first()).toContainText('Gerbang jaringan kantor');

  const tags = main.getByRole('combobox', { name: 'Tag', exact: true });
  await tags.fill('jar');
  await main.getByRole('option', { name: 'jaringan' }).click();
  await expect(page).toHaveURL(/[?&]tags=/);
  await expect(articles(page)).toHaveCount(1);

  await page.reload();
  await expect(main.getByLabel('Space', { exact: true })).toHaveValue(/.+/);
  await expect(main.getByRole('button', { name: 'Hapus tag jaringan' })).toBeVisible();
  await expect(articles(page)).toHaveCount(1);

  await main.getByRole('button', { name: 'Hapus filter' }).click();
  await expect(articles(page)).toHaveCount(2);
  await expect(page).not.toHaveURL(/[?&](space|tags)=/);
  await expect(queryField(page)).toBeFocused();
});

test('a tag filter keeps its name after a reload when it is not among the first ten tags', async ({ page }) => {
  test.setTimeout(120_000);
  await completeSetup(page);
  const kerja = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: kerja.slug, title: 'Gerbang jaringan kantor', body: 'router utama lantai dua' });
  // Suggestions are sorted by name and capped at ten, so zona is the eleventh.
  for (const tag of ['a01', 'a02', 'a03', 'a04', 'a05', 'a06', 'a07', 'a08', 'a09', 'a10', 'zona']) {
    await tagCurrentPage(page, tag);
  }

  await gotoSettled(page, '/search?q=gerbang');
  const main = page.getByRole('main');
  await main.getByRole('combobox', { name: 'Tag', exact: true }).fill('zo');
  await main.getByRole('option', { name: 'zona' }).click();
  await expect(page).toHaveURL(/[?&]tags=/);

  await page.reload();
  await expect(main.getByRole('button', { name: 'Hapus tag zona' })).toBeVisible();
});

test('load more appends the next page', async ({ page }) => {
  test.setTimeout(300_000);
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  for (let n = 1; n <= 25; n += 1) {
    await createPage(page, { space: slug, type: 'Quick Note', title: `Catatan uji ${n}` });
  }
  await gotoSettled(page, '/search?q=' + encodeURIComponent('catatan uji'));
  await expect(articles(page)).toHaveCount(20);
  const more = page.getByRole('button', { name: 'Muat lebih banyak' });
  await more.click();
  await expect(articles(page)).toHaveCount(25);
  await expect(more).toHaveCount(0);
});

test('broken url params, no results and failure states', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Catatan jaringan', body: 'konfigurasi proxy' });

  await gotoSettled(page, '/search?q=jaringan&space=nope&tags=x&from=2026-13-01');
  await expect(articles(page)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Hapus filter' })).toHaveCount(0);

  await gotoSettled(page, '/search?q=xqzvplorbt');
  await expect(page.getByRole('heading', { name: 'Tidak ada yang cocok dengan “xqzvplorbt”.' })).toBeVisible();
  await expect(page.getByText('Coba kata lain, periksa ejaan, atau hapus filter.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hapus filter' })).toHaveCount(0);

  let failing = true;
  await page.route('**/_serverFn/*', async (route) => {
    if (failing && searchQueryOf(route.request().postData()) === 'jaringan') {
      await route.fulfill({ status: 500, contentType: 'text/plain', body: 'boom' });
      return;
    }
    await route.continue();
  });
  await queryField(page).fill('jaringan');
  await expect(page.getByText('Pencarian gagal dimuat.')).toBeVisible();
  await expect(articles(page)).toHaveCount(0);

  failing = false;
  await page.getByRole('button', { name: 'Coba lagi' }).click();
  await expect(articles(page)).toHaveCount(1);
  await expect(page.getByText('Pencarian gagal dimuat.')).toBeHidden();
});

test('an attachment hit opens its page and carries the attachment chip', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Laporan harian' });
  await menu(page, 'Lampiran');
  await page
    .getByRole('complementary', { name: 'Lampiran' })
    .or(page.getByRole('dialog', { name: 'Lampiran' }))
    .locator('input[type="file"]')
    .setInputFiles(filePayload('zebraquartz.txt', 'text/plain', new TextEncoder().encode('isi lampiran')));
  await expect(page.locator('[data-attachment]', { hasText: 'zebraquartz.txt' })).toBeVisible();

  await gotoSettled(page, '/search?q=zebraquartz');
  const hit = articles(page).first();
  await expect(hit).toContainText('zebraquartz.txt');
  await expect(hit).toContainText('Isi lampiran');
  await hit.getByRole('link', { name: /zebraquartz/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Laporan harian' })).toBeVisible();
});

test('degraded marker on the results page', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Catatan jaringan', body: 'konfigurasi proxy internal' });

  await setEmbeddingAvailable(page, false);
  try {
    await gotoSettled(page, '/search?q=jaringan');
    await expect(page.getByText('Pencarian makna sedang tidak tersedia. Hasil memakai kata saja.')).toBeVisible();
    await expect(articles(page).first()).toContainText('Catatan jaringan');
  } finally {
    await setEmbeddingAvailable(page, true);
  }
});

test('on a phone the filters fold into a Filter button with a count and nothing overflows', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Catatan jaringan', body: 'konfigurasi proxy internal' });

  // The sidebar that creates pages is hidden on a phone, so the viewport shrinks after the setup.
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoSettled(page, '/search?q=jaringan');
  const trigger = page.getByRole('button', { name: /^Filter/ });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('main').getByLabel('Space', { exact: true })).toBeHidden();
  await trigger.click();
  await expect(page.getByRole('main').getByLabel('Space', { exact: true })).toBeVisible();
  await page.getByRole('main').getByLabel('Space', { exact: true }).selectOption({ label: 'Kerja' });
  await expect(page.getByRole('button', { name: /^Filter/ })).toContainText('1');
  await expect(articles(page)).toHaveCount(1);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('the search page has no axe violations', async ({ page }) => {
  test.setTimeout(150_000);
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Rotasi sertifikat TLS', body: 'pasang rantai intermediate' });
  await createPageWithBody(page, { space: slug, title: 'Rotasi kunci API', body: 'jadwalkan ulang tiap kuartal' });

  await gotoSettled(page, '/search?q=rotasi');
  await expect(articles(page)).toHaveCount(2);
  await articles(page).first().getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  for (const theme of ['light', 'dark'] as const) {
    await gotoSettled(page, '/search?q=rotasi');
    await applyTheme(page, theme);
    await expect(articles(page)).toHaveCount(2);
    await expectNoA11yViolations(page);

    await gotoSettled(page, '/search');
    await expect(page.getByRole('heading', { name: 'Pencarian terakhir' })).toBeVisible();
    await expectNoA11yViolations(page);

    await gotoSettled(page, '/search?q=xqzvplorbt');
    await expect(page.getByRole('heading', { name: /Tidak ada yang cocok/ })).toBeVisible();
    await expectNoA11yViolations(page);
  }
});

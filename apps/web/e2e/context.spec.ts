import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { postShare } from './helpers/capture';
import { insertTrigger, resetAccount } from './helpers/db';
import { completeSetup, gotoSettled } from './helpers/flows';
import { insertWikiLink, menu, typeInEditor, waitSaved } from './helpers/knowledge';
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

const openRules = async (page: Page) => {
  await menu(page, 'Tampilkan catatan ini saat…');
  return page.getByRole('dialog', { name: 'Tampilkan catatan ini saat…' });
};

test('a rule written in the dialog shows its page on pages that match', async ({ page }) => {
  await completeSetup(page);
  const [guide, incident] = await createNotes(page, ['Cara rollback', 'Insiden malam']);
  if (!guide || !incident) throw new Error('two notes were expected');
  await typeInEditor(page, 'Kemungkinan perlu rollback database.');
  await waitSaved(page);
  await gotoSettled(page, guide.url);

  const dialog = await openRules(page);
  await expect(dialog.getByText('Belum ada aturan untuk catatan ini.')).toBeVisible();
  await dialog.getByRole('radio', { name: 'Kata kunci' }).click();
  await dialog.getByRole('textbox', { name: 'Kata kunci' }).fill('rollback');
  await dialog.getByRole('button', { name: 'Tambah aturan' }).click();
  await expect(dialog.getByRole('listitem')).toContainText('Saat teks halaman atau Inbox memuat “rollback”');

  await dialog.getByRole('radio', { name: 'Halaman' }).click();
  await dialog.getByRole('combobox', { name: 'Halaman' }).fill('Insiden');
  await dialog.getByRole('option', { name: /Insiden malam/ }).click();
  await dialog.getByRole('button', { name: 'Tambah aturan' }).click();
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Saat membuka halaman Insiden malam' })).toBeVisible();

  await gotoSettled(page, incident.url);
  const match = related(page).getByRole('listitem').filter({ hasText: 'Cara rollback' });
  await expect(match).toContainText('Aturan: kata kunci rollback');
  await expect(match).toContainText('Aturan: halaman ini');
});

test('the dialog refuses a duplicate rule and stops at twenty', async ({ page }) => {
  await completeSetup(page);
  const [note] = await createNotes(page, ['Daftar aturan']);
  if (!note) throw new Error('a note was expected');
  for (let index = 1; index <= 19; index += 1) await insertTrigger(note.entityId, { type: 'keyword', value: `kata-${index}` });
  await gotoSettled(page, note.url);

  const dialog = await openRules(page);
  await dialog.getByRole('radio', { name: 'Kata kunci' }).click();
  const keyword = dialog.getByRole('textbox', { name: 'Kata kunci' });
  await keyword.fill('kata-1');
  await dialog.getByRole('button', { name: 'Tambah aturan' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Aturan yang sama sudah ada.');

  await keyword.fill('kata-baru');
  await dialog.getByRole('button', { name: 'Tambah aturan' }).click();
  await expect(dialog.getByText('Batas 20 aturan per catatan. Hapus satu untuk menambah.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Tambah aturan' })).toBeDisabled();

  await dialog.getByRole('button', { name: 'Hapus aturan: Saat teks halaman atau Inbox memuat “kata-1”' }).click();
  await expect(dialog.getByRole('button', { name: 'Tambah aturan' })).toBeEnabled();
});

test('the first Escape closes the open list and keeps the rule dialog', async ({ page }) => {
  await completeSetup(page);
  const [note] = await createNotes(page, ['Aturan', 'Insiden malam']);
  if (!note) throw new Error('a note was expected');
  await gotoSettled(page, note.url);
  const dialog = await openRules(page);
  await dialog.getByRole('radio', { name: 'Halaman' }).click();
  const field = dialog.getByRole('combobox', { name: 'Halaman' });
  await field.fill('Insi');
  await expect(dialog.getByRole('option', { name: /Insiden malam/ })).toBeVisible();

  await field.press('Escape');

  await expect(field).toHaveAttribute('aria-expanded', 'false');
  // A dialog on its way out stays in the document while it animates, so its state is what tells it was not dismissed.
  await expect(dialog).toHaveAttribute('data-state', 'open');
  await expect(field).toHaveValue('Insi');
  await field.press('Escape');
  await expect(dialog).toBeHidden();
});

test('Enter after more typing does not pick the option that was highlighted before', async ({ page }) => {
  await completeSetup(page);
  const [note] = await createNotes(page, ['Aturan', 'Insiden malam']);
  if (!note) throw new Error('a note was expected');
  await gotoSettled(page, note.url);
  const dialog = await openRules(page);
  await dialog.getByRole('radio', { name: 'Halaman' }).click();
  const field = dialog.getByRole('combobox', { name: 'Halaman' });
  await field.fill('Insi');
  await expect(dialog.getByRole('option', { name: /Insiden malam/ })).toBeVisible();
  await field.press('ArrowDown');

  await page.keyboard.type('zzz');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Tambah aturan' }).click();

  await expect(dialog.getByRole('alert')).toHaveText('Pilih halaman dari daftar.');
});

test('a note tapped in the phone sheet opens with the page usable', async ({ page }) => {
  await completeSetup(page);
  const [target, linking] = await createNotes(page, ['Deploy ke production', 'Checklist migrasi']);
  if (!target || !linking) throw new Error('two notes were expected');
  await insertWikiLink(page, 'Deploy', 'Deploy ke production');
  await waitSaved(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoSettled(page, target.url);

  await page.getByRole('button', { name: /Terkait/ }).click();
  await page.getByRole('dialog', { name: 'Terkait' }).getByRole('link', { name: 'Checklist migrasi' }).click();

  await expect(page).toHaveURL(new RegExp(linking.entityId));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // A sheet removed without closing would leave the page deaf to taps.
  await page.getByRole('button', { name: 'Ingatkan aku' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
});

test('M6: a tag deploy rule shows the warning banner on a page tagged deploy', async ({ page }) => {
  await completeSetup(page);
  const [freeze, release, other] = await createNotes(page, ['Freeze rilis', 'Rilis pagi', 'Rotasi sertifikat']);
  if (!freeze || !release || !other) throw new Error('three notes were expected');
  await gotoSettled(page, release.url);
  const tags = page.getByRole('combobox', { name: 'Tag', exact: true });
  await tags.fill('deploy');
  await tags.press('Enter');
  await expect(page.getByRole('button', { name: 'Hapus tag deploy' })).toBeVisible();

  await gotoSettled(page, freeze.url);
  const dialog = await openRules(page);
  await dialog.getByRole('combobox', { name: 'Tag' }).click();
  await dialog.getByRole('option', { name: 'deploy' }).click();
  await dialog.getByRole('switch', { name: 'Tampilkan sebagai peringatan' }).click();
  await dialog.getByRole('textbox', { name: 'Pesan (opsional)' }).fill('Wajib baca sebelum deploy');
  await dialog.getByRole('button', { name: 'Tambah aturan' }).click();
  await expect(dialog.getByRole('listitem')).toContainText('Saat membuka halaman bertag deploy');

  await gotoSettled(page, release.url);
  await expect(warnings(page)).toContainText('Baca sebelum melanjutkan: Freeze rilis. Wajib baca sebelum deploy');

  // The empty panel says the rules have answered, so the missing banner is a verdict and not a page still loading.
  await gotoSettled(page, other.url);
  await expect(related(page).getByText('Belum ada catatan terkait.')).toBeVisible();
  await expect(warnings(page)).toHaveCount(0);
});

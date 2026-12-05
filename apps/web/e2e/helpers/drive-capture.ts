import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createApiToken } from './capture';
import { inboxItems } from './db';
import { gotoSettled } from './flows';

const SNOOZED = 'Perpanjang domain sebelum Jumat';
const NEW_NOTE = 'Pindah VPN ke WireGuard';
const APPENDED = 'Jam backup dipindah ke dua pagi';
const SOURCE = 'Grup WA Tim Infra';

const quickNote = (page: Page) => page.getByRole('dialog', { name: 'Catat cepat' });
const rows = (page: Page) => page.getByRole('list', { name: 'Daftar Inbox' });
const itemActions = (page: Page) => page.getByRole('group', { name: 'Aksi item' });
const tab = (page: Page, name: RegExp) => page.getByRole('tab', { name });

async function openItem(page: Page, text: string): Promise<void> {
  const row = rows(page).getByRole('link', { name: new RegExp(text) });
  await row.click();
  await expect(row).toHaveAttribute('aria-current', /page|true/);
  await expect(page.getByRole('article').getByText(text, { exact: true })).toBeVisible();
}

async function captureNote(page: Page, text: string, source: 'typed' | 'picked' | 'none'): Promise<void> {
  // A key pressed before the app shell renders reaches nobody.
  await expect(page.getByRole('button', { name: 'Catat cepat' })).toBeVisible();
  await page.keyboard.press('Control+Alt+KeyN');
  const dialog = quickNote(page);
  await dialog.getByLabel('Catatan').fill(text);
  if (source === 'typed') await dialog.getByLabel('Sumber').fill(SOURCE);
  if (source === 'picked') {
    await dialog.getByLabel('Sumber').click();
    await dialog.getByRole('option', { name: SOURCE }).click();
  }
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(dialog).toBeHidden();
}

async function driveShareConfirmation(page: Page): Promise<void> {
  const item = (await inboxItems()).find((candidate) => candidate.rawText === SNOOZED);
  if (item === undefined) throw new Error('the first quick note did not reach the Inbox');
  await gotoSettled(page, `/capture/share/done?id=${item.id}`);
  await page.getByLabel('Sumber').fill('Catatan dari HP');
  await page.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText('Sumber disimpan.')).toBeVisible();
}

// Snooze one item, discard and restore another, then triage into a new note and append to that note.
async function driveInbox(page: Page): Promise<void> {
  await gotoSettled(page, '/inbox');
  await openItem(page, SNOOZED);
  await itemActions(page).getByRole('button', { name: 'Tunda' }).click();
  await page.getByRole('menuitem', { name: 'Besok, 08.00' }).click();
  await expect(tab(page, /^Ditunda · 1$/)).toBeVisible();

  await openItem(page, NEW_NOTE);
  await itemActions(page).getByRole('button', { name: 'Buang' }).click();
  await expect(tab(page, /^Dibuang · 1$/)).toBeVisible();
  await tab(page, /^Dibuang/).click();
  await rows(page).getByRole('button', { name: 'Pulihkan' }).click();
  await expect(page.getByRole('heading', { name: 'Tidak ada yang dibuang.' })).toBeVisible();

  await tab(page, /^Baru/).click();
  await openItem(page, NEW_NOTE);
  await itemActions(page).getByRole('button', { name: 'Jadikan catatan baru' }).click();
  await page.getByRole('dialog', { name: 'Jadikan catatan baru' }).getByRole('button', { name: 'Buat catatan' }).click();
  await expect(page.getByRole('textbox', { name: 'Kapan dipakai' })).toBeFocused();

  await gotoSettled(page, '/inbox');
  await openItem(page, APPENDED);
  await itemActions(page).getByRole('button', { name: 'Tambahkan ke catatan' }).click();
  const picker = page.getByRole('dialog', { name: 'Tambahkan ke catatan' });
  await picker.getByRole('combobox', { name: 'Cari catatan tujuan' }).fill(NEW_NOTE);
  await expect(picker.getByRole('option', { name: new RegExp(NEW_NOTE) })).toHaveAttribute('aria-selected', 'true');
  await picker.getByRole('button', { name: 'Tambahkan', exact: true }).click();
  await expect(page.getByText(`Ditambahkan ke “${NEW_NOTE}”.`)).toBeVisible();
}

async function driveApiTokens(page: Page): Promise<void> {
  await createApiToken(page, 'Skrip walk-through');
  await page.getByRole('button', { name: 'Selesai' }).click();
  await page.getByRole('button', { name: 'Cabut' }).click();
  const confirm = page.getByRole('dialog', { name: 'Cabut “Skrip walk-through”?' });
  await confirm.getByRole('button', { name: 'Cabut' }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText('Dicabut', { exact: true })).toBeVisible();
}

// Walks every M5 screen once, so the security recorder sees each capture, Inbox and API token server function.
export async function driveCaptureFlows(page: Page): Promise<void> {
  await captureNote(page, SNOOZED, 'typed');
  await captureNote(page, NEW_NOTE, 'picked');
  await captureNote(page, APPENDED, 'none');
  await driveShareConfirmation(page);
  await driveInbox(page);
  await driveApiTokens(page);
}

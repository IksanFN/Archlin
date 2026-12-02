import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { insertBlockedDelivery, resetAccount } from './helpers/db';
import { completeSetup, gotoSettled, openAccountMenu } from './helpers/flows';
import { createPage, createSpace, editorOf, menu } from './helpers/knowledge';
import { createPageWithBody, embedPending, waitForModelReady } from './helpers/search';

test.beforeEach(async () => {
  await resetAccount();
});

const computed = (locator: Locator, property: string): Promise<string> =>
  locator.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);

async function pressAndHold(page: Page, button: Locator): Promise<void> {
  await button.hover();
  await page.mouse.down();
}

async function release(page: Page): Promise<void> {
  // Moving away first keeps the release from counting as a click on the button.
  await page.mouse.move(0, 0);
  await page.mouse.up();
}

test('buttons scale on press and not under reduced motion', async ({ page }) => {
  await completeSetup(page);
  await gotoSettled(page, '/settings/security');
  const button = page.getByRole('button', { name: 'Ganti password' });

  await expect(button).toBeVisible();
  // Tailwind v4 sets scale and rotate as their own CSS properties, so the transform property itself stays none.
  expect(await computed(button, 'scale')).toBe('none');
  await pressAndHold(page, button);
  await expect.poll(() => computed(button, 'scale')).toBe('0.97');
  await release(page);
  await expect.poll(() => computed(button, 'scale')).toBe('none');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await pressAndHold(page, button);
  // The transition is 120ms; waiting past it proves the press stays flat rather than not having started.
  await page.waitForTimeout(400);
  expect(['none', '1']).toContain(await computed(button, 'scale'));
  await release(page);
});

test('menus open from their trigger', async ({ page }) => {
  await completeSetup(page);
  await openAccountMenu(page);

  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const { origin, centre } = await menu.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { origin: getComputedStyle(element).transformOrigin, centre: `${box.width / 2}px ${box.height / 2}px` };
  });
  expect(origin).not.toBe(centre);
  expect(origin).not.toBe('50% 50%');
  expect(await computed(menu, 'animation-name')).toBe('enter');
});

test('the segmented control indicator slides', async ({ page }) => {
  await completeSetup(page);
  await gotoSettled(page, '/settings/note-types');
  await page.getByRole('link', { name: 'Runbook' }).click();

  const group = page.getByRole('radiogroup', { name: 'Mode review default' });
  await expect(group).toBeVisible();
  const layer = group.locator('xpath=following-sibling::div[@aria-hidden="true"]');
  const before = await computed(layer, 'clip-path');
  const current = await group.getByRole('radio', { checked: true }).innerText();
  const other = current === 'Harian' ? 'Tidak ada' : 'Harian';

  await group.getByRole('radio', { name: other }).click();
  await expect.poll(() => computed(layer, 'clip-path')).not.toBe(before);
});

test('the context card folds with its chevron', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Kartu' });

  const trigger = page.getByRole('button', { name: 'Kartu Konteks' });
  const chevron = trigger.locator('[data-slot="collapsible-chevron"]');
  const content = page.locator('[data-slot="collapsible-content"]');
  await expect(content).toHaveAttribute('data-state', 'open');
  const open = await computed(chevron, 'rotate');

  await trigger.click();
  await expect(content).toHaveAttribute('data-state', 'closed');
  await expect.poll(() => computed(chevron, 'rotate')).not.toBe(open);
});

test('the slash menu opens without animation', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Garis miring' });
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion });
    await editorOf(page).click();
    await page.keyboard.type('/');

    const menu = page.getByRole('listbox');
    await expect(menu).toBeVisible();
    // The popup wrapper, not only the list, must stay still: it is what a keyboard user sees appear.
    const animated = await menu.evaluate((element) => {
      const names: string[] = [];
      for (let node: Element | null = element; node !== null && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.animationName !== 'none' || style.transitionProperty.includes('opacity')) names.push(node.tagName);
      }
      return names;
    });
    expect(animated).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await page.keyboard.press('Backspace');
  }
});

async function openAttachmentsPanel(page: Page): Promise<Locator> {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Panel' });
  await menu(page, 'Lampiran');
  const dock = page.locator('.kb-dock');
  await expect(dock).toBeVisible();
  return dock;
}

test('docked panels slide and fade', async ({ page }) => {
  const dock = await openAttachmentsPanel(page);
  // Only transform and opacity change: they skip layout, and "all" would also animate the width.
  expect((await computed(dock, 'transition-property')).split(',').map((name) => name.trim()).sort()).toEqual(['opacity', 'transform']);
  expect(await computed(dock, 'transition-duration')).toBe('0.32s, 0.32s');
});

// Reduced motion is set before the panel opens: a transition already running when the preference changes would finish its slide.
test('docked panels do not slide under reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openAttachmentsPanel(page);
  // The leaving state is only on the element for 240ms, so the probe reads it on the frame after the attribute appears.
  // It is armed before the key press: the promise lives on window and is read afterwards.
  await page.evaluate(() => {
    const element = document.querySelector('.kb-dock');
    if (element === null) throw new Error('the dock is not on screen');
    (window as unknown as { __leaving: Promise<string> }).__leaving = new Promise<string>((resolve) => {
      new MutationObserver(() => requestAnimationFrame(() => resolve(getComputedStyle(element).transform))).observe(element, {
        attributes: true,
        attributeFilter: ['data-leaving'],
      });
    });
  });
  await page.getByRole('button', { name: 'Tutup panel lampiran' }).click();
  expect(await page.evaluate(() => (window as unknown as { __leaving: Promise<string> }).__leaving)).toBe('none');
});

test('the link picker opens without animation', async ({ page }) => {
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Picker' });
  await editorOf(page).click();
  // The picker lists nothing for an empty query, so one character brings up the create row.
  await page.keyboard.type('[[x');

  const picker = page.getByRole('listbox', { name: 'Pilih halaman untuk ditautkan' });
  await expect(picker).toBeVisible();
  const animated = await picker.evaluate((element) => {
    const names: string[] = [];
    for (let node: Element | null = element; node !== null && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.animationName !== 'none' || style.transitionProperty.includes('opacity')) names.push(node.tagName);
    }
    return names;
  });
  expect(animated).toEqual([]);
});

// Set the preference before navigation so the first opening cannot start a geometry animation.
test('context card does not animate geometry with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Gerak terbatas');
  await createPage(page, { space: slug, type: 'Quick Note', title: 'Konteks tanpa gerak' });
  const trigger = page.getByRole('button', { name: 'Kartu Konteks' });
  const content = page.locator('[data-slot="collapsible-content"]');
  for (const expanded of [false, true]) {
    const frames = await trigger.evaluate(async (button) => {
      if (!(button instanceof HTMLButtonElement)) throw new Error('context card trigger is not a button');
      button.click();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const root = button.closest('[data-slot="collapsible"]');
      if (root === null) throw new Error('context card is missing');
      return root.getAnimations({ subtree: true }).flatMap((animation) =>
        animation.effect instanceof KeyframeEffect ? animation.effect.getKeyframes() : [],
      );
    });
    const geometry = ['height', 'width', 'transform', 'translate', 'scale', 'rotate', 'top', 'left', 'right', 'bottom', 'marginTop', 'marginBottom'];
    expect(frames.some((frame) => geometry.some((property) => property in frame))).toBe(false);
    await expect(trigger).toHaveAttribute('aria-expanded', String(expanded));
    if (expanded) await expect(content).toBeVisible();
    else await expect(content).toBeHidden();
  }
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`context card handles rapid toggles and keyboard with ${reducedMotion} motion`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await completeSetup(page);
    const { slug } = await createSpace(page, 'Konteks interaktif');
    await createPage(page, { space: slug, type: 'Quick Note', title: 'Interaksi kartu' });
    const trigger = page.getByRole('button', { name: 'Kartu Konteks' });
    const content = page.locator('[data-slot="collapsible-content"]');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(content).toBeHidden();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Space');
    await expect(content).toBeVisible();
    await expect(trigger).toBeFocused();
    for (const expanded of [false, true]) {
      await trigger.evaluate(async (button) => {
        if (!(button instanceof HTMLButtonElement)) throw new Error('context card trigger is not a button');
        button.click();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        button.click();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        button.click();
      });
      await expect(trigger).toHaveAttribute('aria-expanded', String(expanded));
      if (expanded) await expect(content).toBeVisible();
      else await expect(content).toBeHidden();
      // Verify the interrupted exit cannot hide content again after the final opening.
      await page.waitForTimeout(250);
      if (expanded) await expect(content).toBeVisible();
      else await expect(content).toBeHidden();
      await expect(trigger).toBeFocused();
    }
  });
}

test('spotlight opens without animation', async ({ page }) => {
  await completeSetup(page);
  const navButton = page.getByRole('complementary', { name: 'Navigasi utama' }).getByRole('button', { name: /Cari/ });
  // Wait for hydration so the window keydown listener for Ctrl+K is attached.
  await expect(navButton).toBeVisible();
  await page.waitForLoadState('networkidle');
  const triggers: readonly { label: string; open: () => Promise<void> }[] = [
    { label: 'shortcut', open: () => page.keyboard.press('Control+k') },
    { label: 'nav button', open: () => navButton.click() },
  ];

  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion });
    for (const trigger of triggers) {
      await trigger.open();
      const dialog = page.getByRole('dialog');
      const scrim = page.locator('[data-slot="dialog-overlay"]');
      await expect(dialog).toBeVisible();
      await expect(scrim).toBeVisible();

      for (const [name, locator] of [
        ['dialog', dialog],
        ['scrim', scrim],
      ] as const) {
        const label = `${reducedMotion} / ${trigger.label} / ${name}`;
        expect(await computed(locator, 'animation-name'), label).toBe('none');
        const transitions = (await computed(locator, 'transition-property')).split(',').map((item) => item.trim());
        expect(transitions.some((item) => item === 'transform' || item === 'translate' || item === 'scale' || item === 'all'), label).toBe(
          false,
        );
      }

      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  }
});

test('load more search rows enter with opacity and transform and stay still under reduced motion', async ({ page }) => {
  test.setTimeout(300_000);
  await completeSetup(page);
  const { slug } = await createSpace(page, 'Kerja');
  for (let n = 1; n <= 21; n += 1) {
    await createPage(page, { space: slug, type: 'Quick Note', title: `Catatan gerak ${n}` });
  }

  const queryPath = '/search?q=' + encodeURIComponent('catatan gerak');
  await gotoSettled(page, queryPath);
  await expect(page.getByRole('article')).toHaveCount(20);
  await page.getByRole('button', { name: 'Muat lebih banyak' }).click();
  await expect(page.getByRole('article')).toHaveCount(21);

  const appended = page.locator('ol > li').nth(20);
  expect(
    (await computed(appended, 'transition-property'))
      .split(',')
      .map((name) => name.trim())
      .sort(),
  ).toEqual(['opacity', 'transform']);
  expect(await computed(appended, 'transition-duration')).toBe('0.2s, 0.2s');
  expect(await computed(appended, 'transition-timing-function')).toBe('cubic-bezier(0.22, 1, 0.36, 1), cubic-bezier(0.22, 1, 0.36, 1)');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoSettled(page, queryPath);
  await expect(page.getByRole('article')).toHaveCount(20);

  // Observe the appended row on the frame it arrives so a starting-style translate would still be visible.
  await page.evaluate(() => {
    const list = document.querySelector('ol');
    if (list === null) throw new Error('the results list is not on screen');
    (window as unknown as { __entered: Promise<{ transform: string; animatedTransform: boolean }> }).__entered = new Promise((resolve) => {
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (!(node instanceof HTMLLIElement)) continue;
            observer.disconnect();
            requestAnimationFrame(() => {
              const animations = node.getAnimations();
              const animatedTransform = animations.some((animation) =>
                animation.effect instanceof KeyframeEffect
                  ? animation.effect.getKeyframes().some((frame) => 'transform' in frame || 'translate' in frame)
                  : false,
              );
              resolve({ transform: getComputedStyle(node).transform, animatedTransform });
            });
            return;
          }
        }
      });
      observer.observe(list, { childList: true });
    });
  });

  await page.getByRole('button', { name: 'Muat lebih banyak' }).click();
  await expect(page.getByRole('article')).toHaveCount(21);
  const reduced = await page.evaluate(() => (window as unknown as { __entered: Promise<{ transform: string; animatedTransform: boolean }> }).__entered);
  expect(reduced.transform).toBe('none');
  expect(reduced.animatedTransform).toBe(false);
});

test('embedding coverage bar scales from the left and drops its transition under reduced motion', async ({ page }) => {
  test.setTimeout(180_000);
  await completeSetup(page);
  await waitForModelReady(page);
  const { slug } = await createSpace(page, 'Kerja');
  await createPageWithBody(page, { space: slug, title: 'Cakupan indeks', body: 'isi catatan untuk uji bar cakupan' });

  await gotoSettled(page, '/settings/system');
  const fill = page.locator('[data-slot="coverage-fill"]');
  // At 0% coverage scaleX(0) collapses the rendered width to 0px, so Playwright treats the fill as hidden until embedded.
  await expect(page.getByRole('progressbar', { name: 'Cakupan pencarian makna' })).toBeVisible();
  await expect(fill).toBeAttached();
  expect(await computed(fill, 'transform-origin')).toMatch(/^0px\b/);
  expect(await computed(fill, 'transform')).toBe('matrix(0, 0, 0, 1, 0, 0)');
  expect((await computed(fill, 'transition-property')).split(',').map((name) => name.trim())).toContain('transform');
  expect(await computed(fill, 'transition-duration')).toBe('0.2s');
  expect(await computed(fill, 'transition-timing-function')).toBe('cubic-bezier(0.22, 1, 0.36, 1)');

  await embedPending(page);
  await page.getByRole('button', { name: 'Muat ulang' }).click();
  await expect(page.getByRole('region', { name: 'Pencarian' }).getByText('100%', { exact: true })).toBeVisible();
  await expect(fill).toBeVisible();
  await expect.poll(() => computed(fill, 'transform')).toBe('matrix(1, 0, 0, 1, 0, 0)');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await computed(fill, 'transition-property')).toBe('none');
});

test('failed job rows enter a leaving state before disappearing and skip movement under reduced motion', async ({ page }) => {
  await completeSetup(page);
  await insertBlockedDelivery({ handlerId: 'kb.motionRetry', errorCode: 'send_failed', attempts: 10 });
  await insertBlockedDelivery({ handlerId: 'kb.motionDismiss', errorCode: 'max_attempts', attempts: 10 });

  await gotoSettled(page, '/settings/system');
  const section = page.getByRole('region', { name: 'Job gagal' });
  const retryRow = section.getByRole('listitem').filter({ hasText: 'kb.motionRetry' });
  await expect(retryRow).toBeVisible();

  await retryRow.evaluate((element) => {
    (
      window as unknown as {
        __rowLeaving: Promise<{ value: string | null; property: string; duration: string; timing: string }>;
      }
    ).__rowLeaving = new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (element.getAttribute('data-leaving') !== 'true') return;
        observer.disconnect();
        const style = getComputedStyle(element);
        resolve({
          value: element.getAttribute('data-leaving'),
          property: style.transitionProperty,
          duration: style.transitionDuration,
          timing: style.transitionTimingFunction,
        });
      });
      observer.observe(element, { attributes: true, attributeFilter: ['data-leaving'] });
    });
  });

  await retryRow.getByRole('button', { name: 'Coba lagi' }).click();
  const observed = await page.evaluate(
    () =>
      (
        window as unknown as {
          __rowLeaving: Promise<{ value: string | null; property: string; duration: string; timing: string }>;
        }
      ).__rowLeaving,
  );
  expect(observed.value).toBe('true');
  expect(
    observed.property
      .split(',')
      .map((name) => name.trim())
      .sort(),
  ).toEqual(['opacity', 'transform']);
  expect(observed.duration).toBe('0.15s, 0.15s');
  expect(observed.timing).toBe('cubic-bezier(0.32, 0, 0.67, 0), cubic-bezier(0.32, 0, 0.67, 0)');
  await expect(section.getByText('kb.motionRetry')).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const dismissRow = section.getByRole('listitem').filter({ hasText: 'kb.motionDismiss' });
  await expect(dismissRow).toBeVisible();
  await dismissRow.evaluate((element) => {
    const transforms: string[] = [];
    (window as unknown as { __reducedRowTransforms: string[] }).__reducedRowTransforms = transforms;
    new MutationObserver(() => {
      if (element.isConnected) transforms.push(getComputedStyle(element).transform);
    }).observe(element, { attributes: true, attributeFilter: ['data-leaving'] });
  });

  await dismissRow.getByRole('button', { name: 'Abaikan' }).click();
  await expect(section.getByText('Tidak ada job gagal.')).toBeVisible();
  const transforms = await page.evaluate(() => (window as unknown as { __reducedRowTransforms: string[] }).__reducedRowTransforms);
  expect(transforms.every((value) => value === 'none')).toBe(true);
});

import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { reloadSettled } from './flows';

// A 44px target measures as 43.99998 on a fractional device pixel ratio; this absorbs that float noise, not a real shortfall.
export const TOUCH_TARGET_PX = 44 - 0.01;

// A padded control's hit area is larger than its box, so the padded edges are tapped instead of measured: a side
// shorter than 44px is tapped 22px from the centre. A tap on another element means a container clips the area or a
// neighbour covers it. A side of 44px or more is its own target; adjacent controls (segments) share that edge.
export async function expectTouchHitArea(locator: Locator, label: string): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  const misses = await locator.evaluate((node, size) => {
    const rect = node.getBoundingClientRect();
    // Hit testing rounds a box to whole CSS pixels (245.42 becomes 245), so the taps sit 0.6px inside the edge.
    const reach = size / 2 - 0.6;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const edges: Array<[string, number, number]> = [];
    if (rect.height < size) edges.push(['top', x, y - reach], ['bottom', x, y + reach]);
    if (rect.width < size) edges.push(['left', x - reach, y], ['right', x + reach, y]);
    return edges.flatMap(([edge, px, py]) => {
      const hit = document.elementFromPoint(px, py);
      if (hit !== null && node.contains(hit)) return [];
      return [`${edge} lands on ${hit === null ? 'nothing' : `${hit.tagName.toLowerCase()} "${hit.className}"`}`];
    });
  }, TOUCH_TARGET_PX);
  expect(misses, `${label} hit area edges outside the control`).toEqual([]);
}

export async function expectNoA11yViolations(page: Page): Promise<void> {
  // axe reads the painted colours, so an entrance animation caught at partial opacity reads as a contrast failure.
  // allSettled because a cancelled animation rejects its finished promise; endless ones (spinners) never settle.
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished),
    ),
  );
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const summary = results.violations.map((violation) => ({
    rule: violation.id,
    impact: violation.impact,
    targets: violation.nodes.map((node) => node.target.join(' ')).slice(0, 5),
  }));
  expect(summary, `axe violations on ${page.url()}`).toEqual([]);
}

export async function applyTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((chosen) => window.localStorage.setItem('archlin.theme', chosen), theme);
  await reloadSettled(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.waitForLoadState('networkidle');
}

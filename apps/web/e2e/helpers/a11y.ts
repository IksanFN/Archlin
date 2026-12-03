import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { reloadSettled } from './flows';

// A 44px target measures as 43.99998 on a fractional device pixel ratio; this absorbs that float noise, not a real shortfall.
export const TOUCH_TARGET_PX = 44 - 0.01;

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

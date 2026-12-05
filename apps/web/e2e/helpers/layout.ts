import { expect } from '@playwright/test';
import type { Locator } from '@playwright/test';

export async function expectNoSidewaysScroll(locator: Locator, label: string): Promise<void> {
  const size = await locator.evaluate((node) => ({ content: node.scrollWidth, box: node.clientWidth }));
  expect(size.content, `${label} scrolls sideways`).toBeLessThanOrEqual(size.box + 1);
}

// A truncated line still holds its whole text, so the characters themselves are measured against every clipping box.
export async function expectTextNotClipped(locator: Locator, text: string): Promise<void> {
  const hidden = await locator.evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const start = node.textContent?.indexOf(needle) ?? -1;
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + needle.length);
      const rect = range.getBoundingClientRect();
      for (let box = node.parentElement; box !== null; box = box.parentElement) {
        if (getComputedStyle(box).overflowX === 'visible') continue;
        if (rect.right > box.getBoundingClientRect().right + 0.5) return `"${needle}" runs past its box`;
      }
      return rect.width > 0 ? null : `"${needle}" has no width`;
    }
    return `"${needle}" is not on screen`;
  }, text);
  expect(hidden).toBeNull();
}

import { describe, expect, it } from 'vitest';
import { exitMs, flipDirection, prefersReducedMotion, segmentClipPath, tabIndicatorTransform } from './motion';

function rect(x: number, y: number, width: number, height: number): DOMRectReadOnly {
  if (typeof DOMRect === 'function') return new DOMRect(x, y, width, height);
  return { x, y, width, height, top: y, left: x, right: x + width, bottom: y + height, toJSON: () => ({}) };
}

describe('motion', () => {
  it('segmentClipPath cuts the active layer down to one segment', () => {
    const container = rect(100, 0, 300, 40);
    expect(segmentClipPath(container, rect(204, 4, 92, 32), 300)).toBe('inset(0 104px 0 104px round 9999px)');
  });

  // A dialog zooming in draws everything at 96%, and nothing measures again once it settles.
  it('segmentClipPath answers in layout pixels when an ancestor is drawn scaled', () => {
    const container = rect(100, 0, 288, 38.4);
    expect(segmentClipPath(container, rect(199.84, 3.84, 88.32, 30.72), 300)).toBe('inset(0 104px 0 104px round 9999px)');
  });

  // A GPU scaling a 1px bar up smears its edge into the next tab, so the bar spans the list and is only ever scaled down.
  it('tabIndicatorTransform moves a list-wide bar under the tab and scales it down to the tab', () => {
    expect(tabIndicatorTransform(rect(10, 0, 400, 40), rect(130, 0, 80, 40), 80)).toBe('translateX(120px) scaleX(0.2)');
  });

  it('tabIndicatorTransform spans the tab box, not a tab scaled down while pressed', () => {
    // An 80px tab pressed to 0.98 draws 78.4px wide, centred where the tab is.
    expect(tabIndicatorTransform(rect(10, 0, 400, 40), rect(130.8, 0, 78.4, 40), 80)).toBe('translateX(120px) scaleX(0.2)');
  });

  it('flipDirection follows the change', () => {
    expect(flipDirection(3, 4)).toBe('up');
    expect(flipDirection(4, 3)).toBe('down');
    expect(flipDirection(4, 4)).toBeNull();
  });

  it('exits run a quarter faster', () => expect(exitMs(200)).toBe(150));

  it('prefersReducedMotion is false during SSR', () => {
    expect(typeof window).toBe('undefined');
    expect(prefersReducedMotion()).toBe(false);
  });
});

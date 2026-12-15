export const MOTION_MS = { fast: 120, base: 200, slow: 320 } as const;

export function exitMs(enterMs: number): number {
  return Math.round(enterMs * 0.75);
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Answered in layout pixels: a rect read while an ancestor is scaled, such as a dialog zooming in, would stay off.
export function segmentClipPath(container: DOMRectReadOnly, segment: DOMRectReadOnly, layoutWidth: number): string {
  const scale = container.width > 0 && layoutWidth > 0 ? container.width / layoutWidth : 1;
  const layout = (drawn: number): number => Math.round((drawn / scale) * 100) / 100;
  return `inset(0 ${layout(container.right - segment.right)}px 0 ${layout(segment.left - container.left)}px round 9999px)`;
}

// The bar spans the list and is scaled down to the tab: a GPU scaling a 1px bar up smears its edge into the next tab.
// A pressed tab is drawn scaled around its centre, so the centre comes from the drawn box and the width from layout.
export function tabIndicatorTransform(container: DOMRectReadOnly, tab: DOMRectReadOnly, layoutWidth: number): string {
  const left = Math.round((tab.left + tab.width / 2 - layoutWidth / 2 - container.left) * 100) / 100;
  const scale = container.width > 0 ? layoutWidth / container.width : 0;
  return `translateX(${left}px) scaleX(${scale})`;
}

export function flipDirection(previous: number, next: number): 'up' | 'down' | null {
  if (next > previous) return 'up';
  if (next < previous) return 'down';
  return null;
}

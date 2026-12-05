import { describe, expect, it } from 'vitest';
import { fontUrls, isShellStylesheet } from './shell-cache';

describe('shell cache', () => {
  it('accepts only built stylesheets and finds the fonts they load', () => {
    expect(isShellStylesheet('/assets/app-1a2b.css')).toBe(true);
    expect(isShellStylesheet('/src/styles/app.css')).toBe(false);
    expect(isShellStylesheet('/assets/../x.css')).toBe(false);
    expect(isShellStylesheet('https://evil.test/assets/app.css')).toBe(false);
    expect(fontUrls("@font-face{src:url(/assets/geist-latin-400.woff2) format('woff2'),url(\"/assets/geist-latin-400.woff\")}")).toEqual([
      '/assets/geist-latin-400.woff2',
      '/assets/geist-latin-400.woff',
    ]);
    expect(fontUrls('a{background:url(/assets/x.png)}b{src:url(https://cdn.test/f.woff2)}')).toEqual([]);
  });
});

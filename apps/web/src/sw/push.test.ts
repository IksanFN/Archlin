import { describe, expect, it } from 'vitest';
import { messages } from '../i18n/id';
import { openTarget, parsePushPayload, safeTargetUrl } from './push';
import type { WindowClients } from './push';

const fallback = {
  title: messages.notifications.fallbackTitle,
  body: messages.notifications.fallbackBody,
  url: '/',
  tag: 'archlin',
};

const valid = { title: 'Hari ini', body: '2 review', url: '/', tag: 'digest:2026-12-11' };

describe('parsePushPayload', () => {
  it('parses a valid payload', () => {
    expect(parsePushPayload(JSON.stringify(valid))).toEqual(valid);
  });

  it('falls back on missing, malformed or oversized fields', () => {
    for (const data of [null, '', '{', 'null', '"teks"', '[]', JSON.stringify({})]) {
      expect(parsePushPayload(data)).toEqual(fallback);
    }
    for (const broken of [
      { ...valid, title: 'a'.repeat(81) },
      { ...valid, body: 'a'.repeat(201) },
      { ...valid, url: 7 },
      { ...valid, url: `/${'a'.repeat(200)}` },
      { ...valid, tag: 'a'.repeat(65) },
      { ...valid, title: '' },
      { title: 'Hari ini', body: '2 review', url: '/' },
    ]) {
      expect(parsePushPayload(JSON.stringify(broken))).toEqual(fallback);
    }
  });

  // The server counts characters, not UTF-16 units, so a body of 200 emoji is a full body and not an oversized one.
  it('measures limits in characters', () => {
    const emoji = { ...valid, body: '🚀'.repeat(200) };
    expect(parsePushPayload(JSON.stringify(emoji))).toEqual(emoji);
  });
});

describe('safeTargetUrl', () => {
  const origin = 'https://archlin.example';

  it('keeps only same-origin paths', () => {
    const link = '/n/0193b6a0-0000-7000-8000-000000000000';
    expect(safeTargetUrl(link, origin)).toBe(link);
    expect(safeTargetUrl('/settings/notifications', origin)).toBe('/settings/notifications');
    for (const bad of [
      'https://evil.id/x',
      'https://archlin.example/x',
      '//evil.id/x',
      'javascript:alert(1)',
      '/\\evil.id',
      // The URL parser drops tabs and newlines, which would leave a protocol-relative address.
      '/\t/evil.id',
      '/\n/evil.id',
      'n/abc',
      '',
    ]) {
      expect(safeTargetUrl(bad, origin)).toBe('/');
    }
  });
});

// The browser allows one focus or one new window per tap, and only a controlled window can be navigated.
function browserWindows(windows: { controlled: boolean }[]) {
  let tapSpent = false;
  const spendTap = () => {
    if (tapSpent) throw new Error('not allowed to open or focus a window');
    tapSpent = true;
  };
  const navigated: string[] = [];
  const opened: string[] = [];
  const clients: WindowClients = {
    async matchAll(options) {
      return windows
        .filter((window) => window.controlled || options.includeUncontrolled === true)
        .map((window) => ({
          async focus() {
            spendTap();
            return {
              async navigate(url: string) {
                if (!window.controlled) throw new TypeError('this window is not controlled');
                navigated.push(url);
              },
            };
          },
        }));
    },
    async openWindow(url) {
      spendTap();
      opened.push(url);
    },
  };
  return { clients, navigated, opened };
}

describe('openTarget', () => {
  const url = 'https://archlin.example/n/0193b6a0-0000-7000-8000-000000000000';

  it('moves an open app window to the target', async () => {
    const { clients, navigated, opened } = browserWindows([{ controlled: true }]);
    await openTarget(clients, url);
    expect(navigated).toEqual([url]);
    expect(opened).toEqual([]);
  });

  it('opens a window when the app is closed', async () => {
    const { clients, opened } = browserWindows([]);
    await openTarget(clients, url);
    expect(opened).toEqual([url]);
  });

  it('still opens the target when the only window cannot be navigated', async () => {
    const { clients, opened } = browserWindows([{ controlled: false }]);
    await openTarget(clients, url);
    expect(opened).toEqual([url]);
  });
});

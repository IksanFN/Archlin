import { describe, expect, it } from 'vitest';
import {
  apiCaptureJsonSchema,
  CAPTURE_TARGET_ID_PATTERN,
  CAPTURE_URL_MAX_CHARS,
  captureUrlSchema,
  inboxListInputSchema,
  INBOX_OFFSET_MAX,
  INBOX_PAGE_SIZE,
  quickCaptureInputSchema,
  snoozeInputSchema,
  triageInputSchema,
  updateSourceInputSchema,
} from './capture';

const id = '0197c000-0000-7000-8000-000000000000';

describe('capture contracts', () => {
  it('accepts only http and https urls up to the limit', () => {
    expect(captureUrlSchema.safeParse('https://example.com/a?b=1').success).toBe(true);
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', 'bukan url', '']) {
      expect(captureUrlSchema.safeParse(url).success, url).toBe(false);
    }
    expect(captureUrlSchema.safeParse(`https://example.com/${'a'.repeat(CAPTURE_URL_MAX_CHARS)}`).success).toBe(false);
  });

  // Every adapter, the multipart share included, then answers the same capture codes from the service.
  it('leaves text, url and label rules to the capture service', () => {
    const input = { clientCaptureId: id, text: '😀'.repeat(100_000), url: 'bukan url', sourceLabel: '😀'.repeat(121) };
    expect(quickCaptureInputSchema.parse(input)).toEqual(input);
    expect(apiCaptureJsonSchema.parse({ text: input.text, url: input.url, sourceLabel: '   ' })).toEqual({
      text: input.text,
      url: input.url,
      sourceLabel: '   ',
    });
    expect(updateSourceInputSchema.parse({ inboxItemId: id, sourceLabel: '   ' })).toEqual({ inboxItemId: id, sourceLabel: '   ' });
  });

  it('defaults the API capture text and refuses unknown keys', () => {
    expect(apiCaptureJsonSchema.parse({})).toEqual({ text: '' });
    expect(apiCaptureJsonSchema.safeParse({ text: 'x', tag: 'y' }).success).toBe(false);
  });

  it('snooze takes a preset or a date, never both', () => {
    expect(snoozeInputSchema.safeParse({ inboxItemId: id, preset: 'tomorrow' }).success).toBe(true);
    expect(snoozeInputSchema.safeParse({ inboxItemId: id, date: '2026-12-05' }).success).toBe(true);
    expect(snoozeInputSchema.safeParse({ inboxItemId: id, preset: 'tomorrow', date: '2026-12-05' }).success).toBe(false);
    expect(snoozeInputSchema.safeParse({ inboxItemId: id, date: '2026-02-31' }).success).toBe(false);
    expect(snoozeInputSchema.safeParse({ inboxItemId: id }).success).toBe(false);
  });

  it('pages the inbox from zero up to the offset limit', () => {
    expect(inboxListInputSchema.parse({ tab: 'new' })).toEqual({ tab: 'new', offset: 0, limit: INBOX_PAGE_SIZE });
    expect(inboxListInputSchema.safeParse({ tab: 'new', offset: INBOX_OFFSET_MAX + 1 }).success).toBe(false);
    expect(inboxListInputSchema.safeParse({ tab: 'triaged' }).success).toBe(false);
  });

  it('lets one call read every item a reader can have loaded, and no more', () => {
    const loadedMax = INBOX_OFFSET_MAX + INBOX_PAGE_SIZE;
    expect(inboxListInputSchema.safeParse({ tab: 'new', limit: loadedMax }).success).toBe(true);
    expect(inboxListInputSchema.safeParse({ tab: 'new', limit: loadedMax + 1 }).success).toBe(false);
    expect(inboxListInputSchema.safeParse({ tab: 'new', limit: 0 }).success).toBe(false);
  });

  it('triage names a namespaced target', () => {
    expect(CAPTURE_TARGET_ID_PATTERN.test('kb.appendToPage')).toBe(true);
    expect(CAPTURE_TARGET_ID_PATTERN.test('appendToPage')).toBe(false);
    expect(triageInputSchema.safeParse({ inboxItemId: id, targetId: 'kb.newPage', input: { title: 'x' } }).success).toBe(true);
    expect(triageInputSchema.safeParse({ inboxItemId: id, targetId: 'kb.New', input: {} }).success).toBe(false);
  });
});

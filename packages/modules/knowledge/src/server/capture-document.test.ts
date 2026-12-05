import { describe, expect, it } from 'vitest';
import { attachmentBlocks, captureCallout, captureQuote, formatCaptureDate } from './capture-document';
import { parseDocument } from './document';

const ATTACHMENT_ID = '0196f2c2-0000-7000-8000-000000000001';
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const linked = (url: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }],
});

const callout = (patch: Partial<Parameters<typeof captureCallout>[0]> = {}) =>
  captureCallout({
    rawText: 'deploy jam 9',
    url: null,
    sourceLabel: 'Grup WA Tim Infra',
    capturedAt: new Date('2026-12-04T20:00:00Z'),
    timeZone: 'Asia/Jakarta',
    attachmentIds: [],
    ...patch,
  });

describe('captureQuote', () => {
  it('quotes each line, keeps blank lines and links the url', () => {
    expect(captureQuote({ rawText: 'Baris 1\r\n\n  Baris 3', url: 'https://x.id/a' })).toEqual({
      type: 'blockquote',
      content: [paragraph('Baris 1'), { type: 'paragraph' }, paragraph('  Baris 3'), linked('https://x.id/a')],
    });
  });

  it('keeps only the link for a capture without text', () => {
    expect(captureQuote({ rawText: '  \n ', url: 'https://x.id/a' })).toEqual({
      type: 'blockquote',
      content: [linked('https://x.id/a')],
    });
  });

  it('is null when there is neither text nor url', () => {
    expect(captureQuote({ rawText: '', url: null })).toBeNull();
    expect(captureQuote({ rawText: ' \n ', url: null })).toBeNull();
  });
});

describe('captureCallout', () => {
  it('opens with the source and the capture date in the owner zone, then text, url and files', () => {
    expect(callout({ url: 'https://x.id/a', attachmentIds: [ATTACHMENT_ID] })).toEqual({
      type: 'callout',
      attrs: { variant: 'info' },
      content: [
        paragraph('📥 Grup WA Tim Infra · 5 Des 2026'),
        paragraph('deploy jam 9'),
        linked('https://x.id/a'),
        { type: 'attachment', attrs: { attachmentId: ATTACHMENT_ID } },
      ],
    });
  });

  it('names the Inbox when the capture has no source and adds nothing for empty text', () => {
    expect(
      callout({ rawText: '', sourceLabel: null, capturedAt: new Date('2026-12-04T05:00:00Z') }).content,
    ).toEqual([paragraph('📥 Inbox · 4 Des 2026')]);
  });

  it('dates the same instant by each owner zone', () => {
    const at = new Date('2026-12-04T20:00:00Z');
    expect(formatCaptureDate(at, 'Asia/Jakarta')).toBe('5 Des 2026');
    expect(formatCaptureDate(at, 'America/New_York')).toBe('4 Des 2026');
  });
});

describe('capture blocks', () => {
  it('every built block passes the server document schema', () => {
    const quote = captureQuote({ rawText: 'a\n\nb', url: 'https://x.id' });
    const blocks = [quote, callout({ url: 'http://x.id/a b', attachmentIds: [ATTACHMENT_ID] }), ...attachmentBlocks([ATTACHMENT_ID])];
    expect(() => parseDocument({ type: 'doc', content: blocks })).not.toThrow();
  });
});

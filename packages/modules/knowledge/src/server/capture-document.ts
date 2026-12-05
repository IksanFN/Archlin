import type { JSONContent } from '@tiptap/core';

// Fixed by spec 8.3: it is part of the note's content, not interface copy.
export const CAPTURE_CALLOUT_MARK = '📥';
export const CAPTURE_SOURCE_FALLBACK = 'Inbox';

const LINE_BREAK = /\r\n?|\n/;

export function formatCaptureDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone }).format(at);
}

const paragraph = (text: string): JSONContent =>
  text === '' ? { type: 'paragraph' } : { type: 'paragraph', content: [{ type: 'text', text }] };

// Lines are kept as written, so a copied chat reads the way it was sent. Text that is only whitespace adds nothing.
function capturedLines(input: { rawText: string; url: string | null }): JSONContent[] {
  const lines = input.rawText.trim() === '' ? [] : input.rawText.split(LINE_BREAK).map(paragraph);
  if (input.url !== null) {
    lines.push({
      type: 'paragraph',
      content: [{ type: 'text', text: input.url, marks: [{ type: 'link', attrs: { href: input.url } }] }],
    });
  }
  return lines;
}

export function captureQuote(input: { rawText: string; url: string | null }): JSONContent | null {
  const lines = capturedLines(input);
  return lines.length === 0 ? null : { type: 'blockquote', content: lines };
}

export function attachmentBlocks(attachmentIds: readonly string[]): JSONContent[] {
  return attachmentIds.map((attachmentId) => ({ type: 'attachment', attrs: { attachmentId } }));
}

export function captureCallout(input: {
  rawText: string;
  url: string | null;
  sourceLabel: string | null;
  capturedAt: Date;
  timeZone: string;
  attachmentIds: readonly string[];
}): JSONContent {
  const source = input.sourceLabel ?? CAPTURE_SOURCE_FALLBACK;
  const heading = paragraph(`${CAPTURE_CALLOUT_MARK} ${source} · ${formatCaptureDate(input.capturedAt, input.timeZone)}`);
  return {
    type: 'callout',
    attrs: { variant: 'info' },
    content: [heading, ...capturedLines(input), ...attachmentBlocks(input.attachmentIds)],
  };
}

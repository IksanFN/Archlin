import type { SearchDocument } from '@archlin/kernel';

export const KEYWORD_BODY_MAX_CHARS = 200_000;
export const CONTEXT_MAX_CHARS = 20_000;

export interface BoundedDocument {
  title: string;
  aliasesText: string;
  contextText: string;
  bodyText: string;
  bodyTruncated: boolean;
  summary: string | null;
}

// Postgres rejects NUL, and the other controls only add noise to the keyword index.
const CONTROL = /(?![\n\t])\p{Cc}|[\p{Zl}\p{Zp}]/gu;

export function stripControlChars(text: string): string {
  return text.replace(CONTROL, '');
}

// UTF-16 length is never below the code point count, so a short string needs no code point walk.
function capCodePoints(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const points = Array.from(text);
  if (points.length <= max) return { text, cut: false };
  return { text: points.slice(0, max).join(''), cut: true };
}

export function boundSearchDocument(doc: SearchDocument): BoundedDocument {
  const body = capCodePoints(stripControlChars(doc.bodyText), KEYWORD_BODY_MAX_CHARS);
  return {
    title: stripControlChars(doc.title),
    aliasesText: doc.aliases.map(stripControlChars).join(' '),
    contextText: capCodePoints(stripControlChars(doc.contextText), CONTEXT_MAX_CHARS).text,
    bodyText: body.text,
    bodyTruncated: body.cut,
    summary: doc.summary === null ? null : stripControlChars(doc.summary),
  };
}

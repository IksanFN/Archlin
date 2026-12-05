import type { SearchDocument } from '@archlin/kernel';
import { firstCodePoints } from '../../contracts';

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

function capCodePoints(text: string, max: number): { text: string; cut: boolean } {
  const capped = firstCodePoints(text, max);
  return { text: capped, cut: capped.length < text.length };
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

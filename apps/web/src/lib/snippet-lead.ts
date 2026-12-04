import type { SnippetPart } from '@archlin/platform/contracts';

const LEAD_WORDS = 4;

// A clamped row shows only its start, so the text before the first match is cut to a few words to keep the match in view.
export function leadToFirstMark(parts: readonly SnippetPart[]): readonly SnippetPart[] {
  const first = parts.findIndex((part) => part.mark);
  if (first <= 0) return parts;
  const lead = parts
    .slice(0, first)
    .map((part) => part.text)
    .join('');
  const words = [...lead.matchAll(/\S+/g)];
  const keepFrom = words[words.length - LEAD_WORDS]?.index;
  if (words.length <= LEAD_WORDS || keepFrom === undefined) return parts;
  return [{ text: `… ${lead.slice(keepFrom)}`, mark: false }, ...parts.slice(first)];
}

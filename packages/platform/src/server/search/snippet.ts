import type { SnippetPart } from '../../contracts';

export const HEADLINE_START = '\u0002';
export const HEADLINE_STOP = '\u0003';
// ts_headline needs the delimiter quoted because it contains spaces.
export const HEADLINE_OPTIONS = `StartSel=${HEADLINE_START},StopSel=${HEADLINE_STOP},MaxFragments=2,MinWords=8,MaxWords=18,FragmentDelimiter=" … "`;

const ELLIPSIS = '…';

export function parseHeadline(text: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let mark = false;
  let rest = text;
  while (rest.length > 0) {
    const boundary = mark ? HEADLINE_STOP : HEADLINE_START;
    const at = rest.indexOf(boundary);
    const chunk = at === -1 ? rest : rest.slice(0, at);
    const clean = chunk.replace(/\s+/g, ' ');
    if (clean !== '') parts.push({ text: clean, mark });
    if (at === -1) break;
    rest = rest.slice(at + 1);
    mark = !mark;
  }
  return parts;
}

export function plainSnippet(text: string, maxChars = 200): SnippetPart[] {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat === '') return [];
  const points = Array.from(flat);
  if (points.length <= maxChars) return [{ text: flat, mark: false }];
  const window = points.slice(0, maxChars + 1);
  const space = window.lastIndexOf(' ');
  const cut = space > 0 ? window.slice(0, space) : points.slice(0, maxChars);
  return [{ text: `${cut.join('').trimEnd()}${ELLIPSIS}`, mark: false }];
}

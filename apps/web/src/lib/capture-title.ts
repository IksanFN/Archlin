import { visibleText } from '@archlin/platform/contracts';

export const SUGGESTED_TITLE_CHARS = 60;

// First line of the capture, cut between words; counted in code points so an emoji is never split.
export function suggestTitle(rawText: string, url: string | null): string {
  const line = rawText.split('\n').map(visibleText).find((candidate) => candidate !== '');
  if (line === undefined) return url === null ? '' : new URL(url).hostname;
  const chars = Array.from(line);
  if (chars.length <= SUGGESTED_TITLE_CHARS) return line;
  // One character past the limit shows whether the limit falls between words.
  const head = chars.slice(0, SUGGESTED_TITLE_CHARS + 1).join('');
  const cut = head.lastIndexOf(' ');
  return cut > 0 ? head.slice(0, cut) : chars.slice(0, SUGGESTED_TITLE_CHARS).join('');
}

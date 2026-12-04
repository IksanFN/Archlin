import { SEARCH_QUERY_MAX } from '../../contracts';

const TOKEN_MAX_CHARS = 64;
const TOKEN_MAX_COUNT = 32;
const QUOTE = '"';

export interface ParsedQuery {
  raw: string;
  terms: string[];
  phrases: string[][];
  excluded: string[];
  text: string;
  isEmpty: boolean;
  hasPositive: boolean;
}

export interface TsQueries {
  positive: string | null;
  excluded: string | null;
  phrase: string | null;
}

// Modifier letters that unaccent rewrites into tsquery punctuation are separators.
const WORD_CHAR = /^(?![ʹ-ʽˆˈˋː])[\p{L}\p{N}]$/u;
const WORD_RUN = /(?:(?![ʹ-ʽˆˈˋː])[\p{L}\p{N}])+/gu;

const isWordChar = (char: string | undefined): boolean => char !== undefined && WORD_CHAR.test(char);

// Cutting by code point keeps an astral character whole.
const clip = (value: string, max: number): string => {
  const points = Array.from(value);
  return points.length <= max ? value : points.slice(0, max).join('');
};

const words = (chars: readonly string[]): string[] =>
  (chars.join('').match(WORD_RUN) ?? []).map((word) => clip(word, TOKEN_MAX_CHARS));

// Every word of a text of any length, for a caller that is not reading a typed query.
export const wordsOf = (text: string): string[] => words(Array.from(text.normalize('NFKC').toLowerCase()));

export function parseQuery(input: string): ParsedQuery {
  const raw = clip(input, SEARCH_QUERY_MAX);
  const chars = Array.from(raw.normalize('NFKC').toLowerCase());
  const terms: string[] = [];
  const phrases: string[][] = [];
  const excluded: string[] = [];
  let tokenCount = 0;
  const room = (): boolean => tokenCount < TOKEN_MAX_COUNT;

  let i = 0;
  while (i < chars.length && room()) {
    const char = chars[i];
    if (char === QUOTE) {
      const close = chars.indexOf(QUOTE, i + 1);
      if (close === -1) {
        i += 1;
        continue;
      }
      const phrase = words(chars.slice(i + 1, close)).slice(0, TOKEN_MAX_COUNT - tokenCount);
      const key = phrase.join(' ');
      if (phrase.length > 0 && !phrases.some((known) => known.join(' ') === key)) {
        phrases.push(phrase);
        tokenCount += phrase.length;
      }
      i = close + 1;
      continue;
    }
    if (!isWordChar(char)) {
      if (char === '-' && !isWordChar(chars[i - 1]) && isWordChar(chars[i + 1])) {
        let end = i + 1;
        while (isWordChar(chars[end])) end += 1;
        const word = clip(chars.slice(i + 1, end).join(''), TOKEN_MAX_CHARS);
        if (!excluded.includes(word)) {
          excluded.push(word);
          tokenCount += 1;
        }
        i = end;
        continue;
      }
      i += 1;
      continue;
    }
    let end = i;
    while (isWordChar(chars[end])) end += 1;
    const word = clip(chars.slice(i, end).join(''), TOKEN_MAX_CHARS);
    if (!terms.includes(word)) {
      terms.push(word);
      tokenCount += 1;
    }
    i = end;
  }

  return {
    raw,
    terms,
    phrases,
    excluded,
    text: [...terms, ...phrases.flat()].join(' '),
    isEmpty: terms.length === 0 && phrases.length === 0 && excluded.length === 0,
    hasPositive: terms.length > 0 || phrases.length > 0,
  };
}

// Tokens are letters and digits minus the modifier letters unaccent turns into punctuation, so no escaping is needed.
export function toTsQueries(query: ParsedQuery): TsQueries {
  const phraseQueries = query.phrases.map((phrase) => `(${phrase.join(' <-> ')})`);
  const positive = [...query.terms.map((term) => `${term}:*`), ...phraseQueries].join(' & ');
  return {
    positive: positive === '' ? null : positive,
    excluded: query.excluded.length === 0 ? null : query.excluded.join(' | '),
    phrase: phraseQueries.length === 0 ? null : phraseQueries.join(' & '),
  };
}

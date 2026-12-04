import { createHash } from 'node:crypto';
import type { ChunkSource } from '@archlin/kernel';

export const CHUNKER_VERSION = 1;
export const CHUNK_BODY_TOKENS = 400;
export const CHUNK_OVERLAP_TOKENS = 50;
export const HEADING_PREFIX_TOKENS = 96;
export const PREFIX_RESERVE_TOKENS = 8;
export const MAX_CHUNKS_PER_ENTITY = 128;

export interface TokenCounter {
  countTokens(text: string): number;
  readonly maxInputTokens: number;
}

export interface Chunk {
  index: number;
  headingPath: string;
  text: string;
  input: string;
}

export function embeddingGeneration(modelKey: string): string {
  return `${modelKey}/c${CHUNKER_VERSION}`;
}

export function chunkInputHash(generation: string, input: string): string {
  return createHash('sha256').update(`${generation}\n${input}`).digest('hex');
}

function splitWords(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

// Exponential search keeps prefix slices short on long inputs before binary search narrows the bound.
function fitCount(max: number, fits: (count: number) => boolean): number {
  if (max <= 0 || !fits(1)) return 0;
  let lo = 1;
  let hi = 2;
  while (hi < max && fits(hi)) {
    lo = hi;
    hi *= 2;
  }
  if (hi > max) hi = max;
  if (hi === lo || fits(hi)) return hi;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function formatPrefix(title: string, headingPath: string): string {
  if (title !== '' && headingPath !== '') return `${title} › ${headingPath}: `;
  if (title !== '') return `${title}: `;
  if (headingPath !== '') return `${headingPath}: `;
  return '';
}

function buildPrefix(title: string, headingPath: string, counter: TokenCounter, maxPrefixTokens: number): string {
  if (maxPrefixTokens <= 0) return '';
  const full = formatPrefix(title, headingPath);
  if (full === '' || counter.countTokens(full) <= maxPrefixTokens) return full;

  if (headingPath !== '') {
    const titleOnly = formatPrefix(title, '');
    if (counter.countTokens(titleOnly) <= maxPrefixTokens) {
      const pathWords = splitWords(headingPath);
      const keep = fitCount(pathWords.length, (k) => counter.countTokens(formatPrefix(title, pathWords.slice(0, k).join(' '))) <= maxPrefixTokens);
      if (keep > 0) return formatPrefix(title, pathWords.slice(0, keep).join(' '));
      if (title === '') {
        const firstPathWord = pathWords[0];
        if (firstPathWord === undefined) return '';
        const points = Array.from(firstPathWord);
        const keepChars = fitCount(points.length, (k) => counter.countTokens(formatPrefix('', points.slice(0, k).join(''))) <= maxPrefixTokens);
        return keepChars > 0 ? formatPrefix('', points.slice(0, keepChars).join('')) : '';
      }
      return titleOnly;
    }
  }

  const titleWords = splitWords(title);
  const keepTitle = fitCount(titleWords.length, (k) => counter.countTokens(formatPrefix(titleWords.slice(0, k).join(' '), '')) <= maxPrefixTokens);
  if (keepTitle > 0) return formatPrefix(titleWords.slice(0, keepTitle).join(' '), '');
  const firstTitleWord = titleWords[0];
  if (firstTitleWord === undefined) return '';
  const points = Array.from(firstTitleWord);
  const keepChars = fitCount(points.length, (k) => counter.countTokens(formatPrefix(points.slice(0, k).join(''), '')) <= maxPrefixTokens);
  return keepChars > 0 ? formatPrefix(points.slice(0, keepChars).join(''), '') : '';
}

// Splitting on code points prevents cutting inside a UTF-16 surrogate pair.
function splitWordByChars(word: string, counter: TokenCounter, maxTokens: number, maxParts: number): string[] {
  if (maxTokens <= 0 || maxParts <= 0) return [];
  const points = Array.from(word);
  const parts: string[] = [];
  let offset = 0;
  while (offset < points.length && parts.length < maxParts) {
    const take = fitCount(points.length - offset, (k) => counter.countTokens(points.slice(offset, offset + k).join('')) <= maxTokens);
    if (take === 0) break;
    parts.push(points.slice(offset, offset + take).join(''));
    offset += take;
  }
  return parts;
}

function truncateText(text: string, counter: TokenCounter, maxTokens: number): string {
  if (text === '' || maxTokens <= 0) return '';
  if (counter.countTokens(text) <= maxTokens) return text;
  const words = splitWords(text);
  const keepWords = fitCount(words.length, (k) => counter.countTokens(words.slice(0, k).join(' ')) <= maxTokens);
  if (keepWords > 0) return words.slice(0, keepWords).join(' ');
  const firstWord = words[0];
  if (firstWord === undefined) return '';
  const points = Array.from(firstWord);
  const keepChars = fitCount(points.length, (k) => counter.countTokens(points.slice(0, k).join('')) <= maxTokens);
  return points.slice(0, keepChars).join('');
}

function splitOversizedParagraph(paragraph: string, counter: TokenCounter, textBudget: number, maxPieces: number): string[] {
  if (textBudget <= 0 || maxPieces <= 0) return [];
  const units = splitWords(paragraph);
  const overlapLimit = Math.min(CHUNK_OVERLAP_TOKENS, Math.max(0, textBudget - 1));
  const pieces: string[] = [];
  let prevUnits: string[] = [];
  let pos = 0;

  while (pos < units.length && pieces.length < maxPieces) {
    const rawCurrent = units[pos];
    if (rawCurrent === undefined) break;

    if (counter.countTokens(rawCurrent) > textBudget) {
      const parts = splitWordByChars(rawCurrent, counter, textBudget, maxPieces - pieces.length);
      if (parts.length === 0) {
        pos += 1;
        prevUnits = [];
        continue;
      }
      units.splice(pos, 1, ...parts);
    }

    const current = units[pos];
    if (current === undefined) break;

    let overlap: string[] = [];
    if (prevUnits.length > 0 && overlapLimit > 0) {
      const keep = fitCount(prevUnits.length, (k) => counter.countTokens(prevUnits.slice(prevUnits.length - k).join(' ')) <= overlapLimit);
      overlap = prevUnits.slice(prevUnits.length - keep);
    }

    // Shrink overlap so at least the next unit fits and pos always advances.
    while (overlap.length > 0 && counter.countTokens([...overlap, current].join(' ')) > textBudget) {
      overlap.shift();
    }

    const take = fitCount(
      units.length - pos,
      (k) => counter.countTokens([...overlap, ...units.slice(pos, pos + k)].join(' ')) <= textBudget,
    );
    if (take === 0) {
      pos += 1;
      prevUnits = [];
      continue;
    }

    const pieceUnits = [...overlap, ...units.slice(pos, pos + take)];
    pieces.push(pieceUnits.join(' '));
    prevUnits = pieceUnits;
    pos += take;
  }

  return pieces;
}

function guardChunk(prefix: string, text: string, counter: TokenCounter, budget: number): { text: string; input: string } {
  const initialInput = prefix + text;
  if (counter.countTokens(initialInput) <= budget) {
    return { text, input: initialInput };
  }
  const words = splitWords(text);
  const keepWords = fitCount(words.length, (k) => counter.countTokens(prefix + words.slice(0, k).join(' ')) <= budget);
  if (keepWords > 0) {
    const trimmed = words.slice(0, keepWords).join(' ');
    return { text: trimmed, input: prefix + trimmed };
  }
  const firstWord = words[0];
  if (firstWord !== undefined) {
    const points = Array.from(firstWord);
    const keepChars = fitCount(points.length, (k) => counter.countTokens(prefix + points.slice(0, k).join('')) <= budget);
    if (keepChars > 0) {
      const trimmed = points.slice(0, keepChars).join('');
      return { text: trimmed, input: prefix + trimmed };
    }
  }
  return { text: '', input: prefix };
}

export function chunkSource(source: ChunkSource, counter: TokenCounter): Chunk[] {
  const budget = Math.max(0, counter.maxInputTokens - PREFIX_RESERVE_TOKENS);
  if (budget === 0) return [];

  const title = source.title.trim();
  const context = source.contextText.trim();
  const maxPrefixTokens = Math.min(HEADING_PREFIX_TOKENS, budget);
  const chunks: Chunk[] = [];

  const pushChunk = (headingPath: string, prefix: string, rawText: string, allowEmptyText: boolean): void => {
    if (chunks.length >= MAX_CHUNKS_PER_ENTITY) return;
    const guarded = guardChunk(prefix, rawText, counter, budget);
    if (!allowEmptyText && guarded.text === '') return;
    chunks.push({
      index: chunks.length,
      headingPath,
      text: guarded.text,
      input: guarded.input,
    });
  };

  if (title !== '' || context !== '') {
    const prefix = buildPrefix(title, '', counter, maxPrefixTokens);
    const textBudget = Math.max(0, Math.min(CHUNK_BODY_TOKENS, budget - counter.countTokens(prefix)));
    const text = truncateText(context, counter, textBudget);
    pushChunk('', prefix, text, true);
  }

  for (const section of source.sections) {
    if (chunks.length >= MAX_CHUNKS_PER_ENTITY) break;
    const paragraphs = section.text
      .split(/\n+/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (paragraphs.length === 0) continue;

    const headingPath = section.headingPath.trim();
    const prefix = buildPrefix(title, headingPath, counter, maxPrefixTokens);
    const textBudget = Math.max(0, Math.min(CHUNK_BODY_TOKENS, budget - counter.countTokens(prefix)));
    if (textBudget === 0) continue;

    let pending = '';
    const flushPending = (): void => {
      if (pending !== '') {
        pushChunk(headingPath, prefix, pending, false);
        pending = '';
      }
    };

    for (const paragraph of paragraphs) {
      if (chunks.length >= MAX_CHUNKS_PER_ENTITY) break;
      if (counter.countTokens(paragraph) <= textBudget) {
        if (pending === '') {
          pending = paragraph;
        } else {
          const combined = `${pending}\n${paragraph}`;
          if (counter.countTokens(combined) <= textBudget) {
            pending = combined;
          } else {
            flushPending();
            if (chunks.length >= MAX_CHUNKS_PER_ENTITY) break;
            pending = paragraph;
          }
        }
      } else {
        flushPending();
        if (chunks.length >= MAX_CHUNKS_PER_ENTITY) break;
        const pieces = splitOversizedParagraph(paragraph, counter, textBudget, MAX_CHUNKS_PER_ENTITY - chunks.length);
        for (const piece of pieces) {
          pushChunk(headingPath, prefix, piece, false);
        }
      }
    }

    flushPending();
  }

  return chunks;
}

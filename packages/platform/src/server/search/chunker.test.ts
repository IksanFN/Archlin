import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CHUNK_BODY_TOKENS,
  CHUNK_OVERLAP_TOKENS,
  CHUNKER_VERSION,
  HEADING_PREFIX_TOKENS,
  MAX_CHUNKS_PER_ENTITY,
  PREFIX_RESERVE_TOKENS,
  chunkInputHash,
  chunkSource,
  embeddingGeneration,
  type TokenCounter,
} from './chunker';

const words: TokenCounter = { countTokens: (t) => t.split(/\s+/).filter(Boolean).length, maxInputTokens: 510 };
const chars3: TokenCounter = { countTokens: (t) => Math.ceil(t.length / 3), maxInputTokens: 510 };

describe('chunkSource', () => {
  it('chunk 0 holds title and context and later chunks carry title and heading path', () => {
    const chunks = chunkSource(
      { title: 'Deploy', contextText: 'naikin ke prod', sections: [{ headingPath: 'Langkah', text: 'tag rilis' }] },
      words,
    );
    expect(chunks.map((c) => c.input)).toEqual(['Deploy: naikin ke prod', 'Deploy › Langkah: tag rilis']);
    expect(chunks.map((c) => ({ index: c.index, headingPath: c.headingPath, text: c.text }))).toEqual([
      { index: 0, headingPath: '', text: 'naikin ke prod' },
      { index: 1, headingPath: 'Langkah', text: 'tag rilis' },
    ]);
  });

  it('a long section splits on paragraphs with 50 tokens of overlap', () => {
    const para = (n: number) => Array.from({ length: 300 }, (_, i) => `p${n}w${i}`).join(' ');
    const chunks = chunkSource(
      { title: 'T', contextText: '', sections: [{ headingPath: '', text: `${para(1)}\n${para(2)}` }] },
      words,
    );
    expect(chunks.slice(1).map((c) => words.countTokens(c.text))).toEqual([300, 300]);
    const giant = chunkSource(
      { title: 'T', contextText: '', sections: [{ headingPath: '', text: para(3).repeat(2) }] },
      words,
    ).slice(1);
    expect(giant[1]?.text.split(' ').slice(0, 50)).toEqual(giant[0]?.text.split(' ').slice(-50));
  });

  it('a single 3000-char word is split and never exceeds the token budget', () => {
    const chunks = chunkSource({ title: 'T', contextText: '', sections: [{ headingPath: '', text: 'x'.repeat(3000) }] }, chars3);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(chars3.countTokens(c.input)).toBeLessThanOrEqual(510 - PREFIX_RESERVE_TOKENS);
  });

  it('caps title and heading path at 96 tokens', () => {
    const long = Array.from({ length: 200 }, (_, i) => `h${i}`).join(' ');
    const [, first] = chunkSource({ title: long, contextText: '', sections: [{ headingPath: long, text: 'isi' }] }, words);
    expect(first).toBeDefined();
    const input = first?.input ?? '';
    expect(words.countTokens(input.slice(0, input.lastIndexOf(': ') + 2))).toBeLessThanOrEqual(HEADING_PREFIX_TOKENS);
  });

  it('trims heading path before trimming the title when the prefix exceeds 96 tokens', () => {
    const longPath = Array.from({ length: 120 }, (_, i) => `p${i}`).join(' ');
    const [, first] = chunkSource({ title: 'Short Title', contextText: '', sections: [{ headingPath: longPath, text: 'isi' }] }, words);
    expect(first?.input.startsWith('Short Title › p0 ')).toBe(true);
    const input = first?.input ?? '';
    expect(words.countTokens(input.slice(0, input.lastIndexOf(': ') + 2))).toBeLessThanOrEqual(HEADING_PREFIX_TOKENS);
  });

  it('stops at 128 chunks', () => {
    const sections = Array.from({ length: 200 }, (_, i) => ({ headingPath: `S${i}`, text: `isi ${i}` }));
    const chunks = chunkSource({ title: 'T', contextText: 'k', sections }, words);
    expect(chunks).toHaveLength(MAX_CHUNKS_PER_ENTITY);
    expect(chunks.map((c) => c.index)).toEqual(Array.from({ length: MAX_CHUNKS_PER_ENTITY }, (_, i) => i));
  });

  it('returns no chunks for an empty source and the same inputs for equal sources', () => {
    expect(chunkSource({ title: '', contextText: '', sections: [] }, words)).toEqual([]);
    const s = { title: 'T', contextText: 'c', sections: [{ headingPath: 'H', text: 'a b' }] };
    expect(chunkSource(s, words)).toEqual(chunkSource(structuredClone(s), words));
  });

  it('truncates oversized context text and skips blank sections', () => {
    const longContext = Array.from({ length: 500 }, (_, i) => `c${i}`).join(' ');
    const chunks = chunkSource(
      {
        title: 'T',
        contextText: longContext,
        sections: [
          { headingPath: 'Kosong', text: '   \n\n  ' },
          { headingPath: 'Isi', text: 'halo' },
        ],
      },
      words,
    );
    expect(chunks).toHaveLength(2);
    expect(words.countTokens(chunks[0]?.text ?? '')).toBeLessThanOrEqual(CHUNK_BODY_TOKENS);
    expect(chunks[1]?.headingPath).toBe('Isi');

    const singleWordChunks = chunkSource({ title: 'T', contextText: '😀'.repeat(1500), sections: [] }, chars3);
    expect(singleWordChunks).toHaveLength(1);
    const text = singleWordChunks[0]?.text ?? '';
    expect(chars3.countTokens(singleWordChunks[0]?.input ?? '')).toBeLessThanOrEqual(510 - PREFIX_RESERVE_TOKENS);
    expect(text.isWellFormed()).toBe(true);
  });

  it('enforces the final token budget even when concatenation adds tokens or maxInputTokens is small', () => {
    const superadditive: TokenCounter = {
      maxInputTokens: 20,
      countTokens: (t) => t.split(/\s+/).filter(Boolean).length + (t.includes(': ') && !t.endsWith(': ') ? 3 : 0),
    };
    const chunks = chunkSource(
      {
        title: 'One Two',
        contextText: 'a b c d e f g h i j k l',
        sections: [{ headingPath: 'Three', text: Array.from({ length: 30 }, (_, i) => `w${i}`).join(' ') }],
      },
      superadditive,
    );
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(superadditive.countTokens(c.input)).toBeLessThanOrEqual(20 - PREFIX_RESERVE_TOKENS);
    }
  });
});

describe('embeddingGeneration and chunkInputHash', () => {
  it('the generation key includes the chunker version', () => {
    expect(CHUNKER_VERSION).toBe(1);
    expect(CHUNK_OVERLAP_TOKENS).toBe(50);
    expect(embeddingGeneration('multilingual-e5-small@761b726dd34f/q8')).toBe('multilingual-e5-small@761b726dd34f/q8/c1');
  });

  it('hashes the generation and input separated by a newline', () => {
    const generation = embeddingGeneration('multilingual-e5-small@761b726dd34f/q8');
    const input = 'Deploy: naikin ke prod';
    const expected = createHash('sha256').update(`${generation}\n${input}`).digest('hex');
    expect(chunkInputHash(generation, input)).toBe(expected);
    expect(chunkInputHash(generation, 'Deploy: lain')).not.toBe(expected);
  });
});

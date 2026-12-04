import type { SearchDocument } from '@archlin/kernel';
import { describe, expect, it } from 'vitest';
import { CONTEXT_MAX_CHARS, KEYWORD_BODY_MAX_CHARS, boundSearchDocument, stripControlChars } from './text-bounds';

const doc: SearchDocument = {
  title: 'Judul',
  aliases: ['satu', 'dua'],
  contextText: 'konteks',
  bodyText: 'isi',
  summary: null,
  noteTypeId: null,
};

describe('boundSearchDocument', () => {
  it('caps the body at 200k code points and flags the cut', () => {
    const bounded = boundSearchDocument({ ...doc, bodyText: '😀'.repeat(KEYWORD_BODY_MAX_CHARS + 1) });
    expect(Array.from(bounded.bodyText)).toHaveLength(KEYWORD_BODY_MAX_CHARS);
    expect(bounded.bodyTruncated).toBe(true);
  });

  it('does not flag a body that fits, even when its UTF-16 length is over the cap', () => {
    const bounded = boundSearchDocument({ ...doc, bodyText: '😀'.repeat(KEYWORD_BODY_MAX_CHARS) });
    expect(Array.from(bounded.bodyText)).toHaveLength(KEYWORD_BODY_MAX_CHARS);
    expect(bounded.bodyTruncated).toBe(false);
  });

  it('caps the context at 20k code points without flagging it', () => {
    const bounded = boundSearchDocument({ ...doc, contextText: 'x'.repeat(CONTEXT_MAX_CHARS + 5) });
    expect(bounded.contextText).toHaveLength(CONTEXT_MAX_CHARS);
    expect(bounded.bodyTruncated).toBe(false);
  });

  it('joins aliases with a space and strips control characters from every field', () => {
    const bounded = boundSearchDocument({
      ...doc,
      title: 'a\u0000b',
      aliases: ['x\u0001', 'y'],
      contextText: 'c\u0002',
      bodyText: 'd\u0003',
      summary: 's\u0004',
    });
    expect(bounded).toEqual({
      title: 'ab',
      aliasesText: 'x y',
      contextText: 'c',
      bodyText: 'd',
      bodyTruncated: false,
      summary: 's',
    });
  });
});

describe('stripControlChars', () => {
  it('drops control characters but keeps line breaks and tabs', () => {
    expect(stripControlChars('a\u0002b\u0003c\nd\te' + String.fromCharCode(0x2028) + 'f')).toBe('abc\nd\tef');
  });

  it('drops C1 controls and the paragraph separator', () => {
    expect(stripControlChars('a\u0085b\u009fc' + String.fromCharCode(0x2029) + 'd')).toBe('abcd');
  });
});

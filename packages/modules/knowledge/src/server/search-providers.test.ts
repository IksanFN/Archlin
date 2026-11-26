import { describe, expect, it } from 'vitest';
import type { FieldDefinition } from '../shared/field-schema';
import { pageSearchFields } from './search-providers';

const field = (key: string, searchWeight?: FieldDefinition['searchWeight']): FieldDefinition => ({
  key,
  label: key,
  type: 'text',
  ...(searchWeight === undefined ? {} : { searchWeight }),
});

describe('pageSearchFields', () => {
  it('sends B fields to the context, C and unweighted fields to the body, and drops none', () => {
    const result = pageSearchFields({
      fieldSchema: [field('a', 'B'), field('b', 'C'), field('c'), field('d', 'none')],
      properties: { a: 'satu', b: 'dua', c: 'tiga', d: 'empat' },
    });
    expect(result).toEqual({ context: ['satu'], body: ['dua', 'tiga'] });
  });

  it('keeps the order of the schema, trims strings and renders numbers', () => {
    const result = pageSearchFields({
      fieldSchema: [{ ...field('n', 'B'), type: 'number' }, field('t', 'B')],
      properties: { t: '  spasi  ', n: 12.5 },
    });
    expect(result.context).toEqual(['12.5', 'spasi']);
  });

  it('skips empty values and keys the schema no longer defines', () => {
    const result = pageSearchFields({
      fieldSchema: [field('a', 'B'), field('b', 'C'), field('c', 'C')],
      properties: { a: '   ', b: null, legacy: 'tersembunyi' },
    });
    expect(result).toEqual({ context: [], body: [] });
  });

  it('ignores a stored value that is neither a string nor a number', () => {
    const result = pageSearchFields({ fieldSchema: [field('a', 'B')], properties: { a: { nested: true } } });
    expect(result).toEqual({ context: [], body: [] });
  });

  it('does not read a key inherited from the prototype', () => {
    const result = pageSearchFields({ fieldSchema: [field('toString', 'B')], properties: {} });
    expect(result).toEqual({ context: [], body: [] });
  });
});

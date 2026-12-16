import { describe, expect, it } from 'vitest';
import { addTriggerInputSchema } from './context';

const entityId = '01890a5d-ac96-774b-bcce-b302099a8057';
const rule = { entityId, type: 'keyword', value: 'deploy', severity: 'info', message: null } as const;
const accepts = (input: Record<string, unknown>) => addTriggerInputSchema.safeParse({ ...rule, ...input }).success;

describe('addTriggerInputSchema', () => {
  it('trims the value and the message', () => {
    expect(addTriggerInputSchema.parse({ ...rule, value: '  naik ke prod ', message: ' baca dulu ' })).toMatchObject({
      value: 'naik ke prod',
      message: 'baca dulu',
    });
  });

  it('counts a keyword in characters, from 2 to 100', () => {
    expect(accepts({ value: '🚀' })).toBe(false);
    expect(accepts({ value: '🚀🚀' })).toBe(true);
    expect(accepts({ value: '🚀'.repeat(100) })).toBe(true);
    expect(accepts({ value: 'a'.repeat(101) })).toBe(false);
  });

  it('refuses a keyword with a line break or another control character', () => {
    expect(accepts({ value: 'naik\nprod' })).toBe(false);
    expect(accepts({ value: 'naik\rprod' })).toBe(false);
    expect(accepts({ value: 'naik\u0000prod' })).toBe(false);
    expect(accepts({ value: 'naik prod' })).toBe(false);
  });

  it('wants an id as the value of every other kind of rule', () => {
    for (const type of ['entity', 'tag', 'space']) {
      expect(accepts({ type, value: 'deploy' })).toBe(false);
      expect(accepts({ type, value: entityId })).toBe(true);
    }
  });

  it('keeps a message between 1 and 200 characters, without NUL', () => {
    expect(accepts({ message: '   ' })).toBe(false);
    expect(accepts({ message: 'a'.repeat(201) })).toBe(false);
    expect(accepts({ message: 'baca\u0000dulu' })).toBe(false);
    expect(accepts({ message: 'baca dulu\nlalu jalankan' })).toBe(true);
  });
});

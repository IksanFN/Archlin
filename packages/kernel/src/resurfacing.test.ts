import { describe, expect, it } from 'vitest';
import { SURFACE_ACTION_ID_PATTERN, SURFACE_KEY_PATTERN } from './resurfacing';

const ID = '019a0000-0000-7000-8000-000000000000';

describe('surface item identifiers', () => {
  it.each([
    `once:${ID}:2026-12-11`,
    `spaced:${ID}:2026-12-11`,
    'inbox:2026-12-11',
    `rediscover:${ID}:2026-12-11`,
    'digest:2026-12-11',
    `test:${ID}`,
    `fixtureDue:${ID}:2026-12-11`,
    `once:${'a'.repeat(150)}`,
  ])('accepts the key %s', (key) => {
    expect(SURFACE_KEY_PATTERN.test(key)).toBe(true);
  });

  it.each(['Digest:x', 'digest:', 'digest', ':x', 'digest:a b', 'digest:x\n', `once:${'a'.repeat(151)}`])(
    'refuses the key %j',
    (key) => {
      expect(SURFACE_KEY_PATTERN.test(key)).toBe(false);
    },
  );

  it('accepts plain action names up to 32 characters and nothing else', () => {
    for (const id of ['done', 'remember', 'snoozeWeek', 'a'.repeat(32)]) expect(SURFACE_ACTION_ID_PATTERN.test(id)).toBe(true);
    for (const id of ['', 'Done', 'snooze-week', '1day', 'a'.repeat(33)]) expect(SURFACE_ACTION_ID_PATTERN.test(id)).toBe(false);
  });
});

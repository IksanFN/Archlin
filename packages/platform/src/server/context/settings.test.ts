import { describe, expect, it } from 'vitest';
import { ContextSettingsError, parseContextSettings } from './settings';

describe('context settings', () => {
  it('accepts the spec default and refuses values outside 0.5..0.99 or unknown keys', () => {
    expect(parseContextSettings({ similarThreshold: 0.8 })).toEqual({ similarThreshold: 0.8 });
    for (const input of [{ similarThreshold: 1 }, { similarThreshold: 0.49 }, { similarThreshold: 0.8, extra: true }]) {
      expect(() => parseContextSettings(input)).toThrow(ContextSettingsError);
    }
  });
});

import { describe, expect, it } from 'vitest';
import { formatSaveDuration } from './format-duration';

describe('formatSaveDuration', () => {
  it('formats save time in seconds with one decimal in Indonesian', () => {
    expect(formatSaveDuration(840)).toBe('0,8 detik');
    expect(formatSaveDuration(0)).toBe('0,0 detik');
    expect(formatSaveDuration(12_345)).toBe('12,3 detik');
    expect(formatSaveDuration(600_000)).toBe('600,0 detik');
  });
});

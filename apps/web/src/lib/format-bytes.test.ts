import { describe, expect, it } from 'vitest';
import { formatBytes } from './format-bytes';

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [1536, '1,5 KB'],
    [1_048_524, '1.023,9 KB'],
    [1_048_575, '1 MB'],
    [5_242_880, '5 MB'],
    [1_073_741_823, '1 GB'],
    [1_610_612_736, '1,5 GB'],
  ])('%d → %s', (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });

  it('clamps negative or non-finite values to 0 B', () => {
    expect(formatBytes(-10)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
  });

  it('keeps values above 1024 GB in GB', () => {
    expect(formatBytes(1024 * 1024 * 1024 * 1024)).toBe('1.024 GB');
  });
});

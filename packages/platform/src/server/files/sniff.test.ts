import { PNG_HEAD, pdfFixture, utf8 } from '@archlin/testing/files';
import { describe, expect, it } from 'vitest';
import { sniffMime } from './sniff';

describe('sniffMime', () => {
  it('names a type from bytes and only trusts a declared text type for valid UTF-8', async () => {
    expect(await sniffMime({ head: pdfFixture('Halo').subarray(0, 4100), declaredMime: 'text/plain' })).toBe('application/pdf');
    expect(await sniffMime({ head: PNG_HEAD, declaredMime: null })).toBe('image/png');
    expect(await sniffMime({ head: utf8('halo'), declaredMime: 'text/plain' })).toBe('text/plain');
    expect(await sniffMime({ head: utf8('halo'), declaredMime: null })).toBe('application/octet-stream');
    expect(await sniffMime({ head: Uint8Array.of(0xff, 0xfe, 0xfd), declaredMime: 'text/plain' })).toBe('application/octet-stream');
    expect(await sniffMime({ head: utf8('<svg xmlns="http://www.w3.org/2000/svg"/>'), declaredMime: 'image/svg+xml' })).toBe(
      'application/octet-stream',
    );
  });
});

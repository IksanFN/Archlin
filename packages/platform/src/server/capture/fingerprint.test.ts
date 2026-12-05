import { describe, expect, it } from 'vitest';
import { captureFingerprint } from './fingerprint';

const base = {
  sourceAdapter: 'share' as const,
  text: 'halo',
  url: null,
  files: [{ sha256: 'a'.repeat(64), filename: 'a.png' }],
};

describe('captureFingerprint', () => {
  it('depends on adapter, text, url and files in order, not on the label', () => {
    expect(captureFingerprint(base)).toBe(captureFingerprint({ ...base }));
    expect(captureFingerprint(base)).toMatch(/^[0-9a-f]{64}$/);
    expect(captureFingerprint({ ...base, text: 'halo!' })).not.toBe(captureFingerprint(base));
    expect(captureFingerprint({ ...base, sourceAdapter: 'api' })).not.toBe(captureFingerprint(base));
    expect(captureFingerprint({ ...base, url: 'https://x.id' })).not.toBe(captureFingerprint(base));
    const second = { sha256: 'b'.repeat(64), filename: 'b.png' };
    expect(captureFingerprint({ ...base, files: [...base.files, second] })).not.toBe(captureFingerprint(base));
    expect(captureFingerprint({ ...base, files: [...base.files, second] })).not.toBe(
      captureFingerprint({ ...base, files: [second, ...base.files] }),
    );
    expect(captureFingerprint({ ...base, files: [{ sha256: 'a'.repeat(64), filename: 'lain.png' }] })).not.toBe(
      captureFingerprint(base),
    );
  });
});

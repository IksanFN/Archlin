import { describe, expect, it } from 'vitest';
import { isAcceptedCaptureMime } from './accepted-mime';

describe('isAcceptedCaptureMime', () => {
  it.each([
    ['image/png', true],
    ['image/heic', true],
    ['image/svg+xml', false],
    ['application/pdf', true],
    ['text/plain', true],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', true],
    ['application/octet-stream', false],
    ['text/html', false],
    ['text/markdown', false],
    ['application/xml', false],
    ['application/x-msdownload', false],
  ])('accepts %s: %s', (mime, ok) => {
    expect(isAcceptedCaptureMime(mime)).toBe(ok);
  });
});

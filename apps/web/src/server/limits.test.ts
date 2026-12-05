import { ATTACHMENT_MAX_BYTES, PAGE_SAVE_CLIENT_MAX_BYTES, PAGE_SAVE_MAX_BYTES } from '@archlin/modules-knowledge/shared';
import { CAPTURE_BODY_MAX_BYTES } from '@archlin/platform/contracts';
import { describe, expect, it } from 'vitest';
import { CAPTURE_BODY_BYTES, FILE_UPLOAD_BYTES, LARGE_BODY_BYTES, bodyLimitFor } from './limits';

describe('bodyLimitFor', () => {
  it('allows 5 MB only for the page save functions', () => {
    expect(bodyLimitFor('/_serverFn/kb-save-page')).toBe(5_242_880);
    expect(bodyLimitFor('/_serverFn/kb-overwrite-page')).toBe(5_242_880);
    expect(bodyLimitFor('/_serverFn/kb-save-page-x')).toBe(1_048_576);
    expect(bodyLimitFor('/_serverFn/abc123')).toBe(1_048_576);
  });

  it('capture routes get the 20 MB capture limit', () => {
    expect(CAPTURE_BODY_BYTES).toBe(CAPTURE_BODY_MAX_BYTES);
    expect(bodyLimitFor('/capture/share')).toBe(20_971_520);
    expect(bodyLimitFor('/api/capture')).toBe(20_971_520);
    expect(bodyLimitFor('/capture/share/done')).toBe(1_048_576);
  });

  it('bodyLimitFor /files is the attachment limit', () => {
    expect(FILE_UPLOAD_BYTES).toBe(ATTACHMENT_MAX_BYTES);
    expect(bodyLimitFor('/files')).toBe(ATTACHMENT_MAX_BYTES);
    expect(bodyLimitFor('/files/00000000-0000-7000-8000-000000000001')).toBe(1_048_576);
  });

  it('the page save body cap matches the client cap owner', () => {
    expect(LARGE_BODY_BYTES).toBe(PAGE_SAVE_MAX_BYTES);
    expect(PAGE_SAVE_CLIENT_MAX_BYTES).toBeLessThan(PAGE_SAVE_MAX_BYTES);
  });
});

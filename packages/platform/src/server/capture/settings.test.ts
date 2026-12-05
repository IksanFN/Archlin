import { describe, expect, it } from 'vitest';
import { parseCaptureSettings } from './settings';

describe('parseCaptureSettings', () => {
  it('accepts thresholds between 0 and 1 and rejects anything else', () => {
    expect(parseCaptureSettings({ duplicateThresholds: { semantic: 0.92, trigram: 0.8 } })).toEqual({
      duplicateThresholds: { semantic: 0.92, trigram: 0.8 },
    });
    const invalid = expect.objectContaining({ code: 'invalid_capture_settings' });
    expect(() => parseCaptureSettings({ duplicateThresholds: { semantic: 1.2, trigram: 0.8 } })).toThrow(invalid);
    expect(() => parseCaptureSettings({ duplicateThresholds: { semantic: 0.9, trigram: -0.1 } })).toThrow(invalid);
    expect(() => parseCaptureSettings({ duplicateThresholds: { semantic: 0.9 } })).toThrow(invalid);
    expect(() => parseCaptureSettings({ duplicateThresholds: { semantic: 0.9, trigram: 0.8 }, extra: 1 })).toThrow(invalid);
  });
});

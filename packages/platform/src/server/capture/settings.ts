import { z } from 'zod';

export interface CaptureSettings {
  duplicateThresholds: { semantic: number; trigram: number };
}

export class CaptureSettingsError extends Error {
  override readonly name = 'CaptureSettingsError';
  readonly code = 'invalid_capture_settings' as const;

  constructor(message = 'Capture settings are invalid') {
    super(message);
  }
}

const similarity = z.number().min(0).max(1);

const captureSettingsSchema: z.ZodType<CaptureSettings> = z.strictObject({
  duplicateThresholds: z.strictObject({ semantic: similarity, trigram: similarity }),
});

export function parseCaptureSettings(input: unknown): CaptureSettings {
  const parsed = captureSettingsSchema.safeParse(input);
  if (!parsed.success) throw new CaptureSettingsError();
  return parsed.data;
}

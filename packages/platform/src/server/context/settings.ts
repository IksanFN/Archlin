import { z } from 'zod';

export interface ContextSettings {
  readonly similarThreshold: number;
}

export class ContextSettingsError extends Error {
  override readonly name = 'ContextSettingsError';
  readonly code = 'invalid_context_settings' as const;

  constructor(message = 'Context settings are invalid') {
    super(message);
  }
}

const contextSettingsSchema: z.ZodType<ContextSettings> = z.strictObject({
  similarThreshold: z.number().min(0.5).max(0.99),
});

export function parseContextSettings(input: unknown): ContextSettings {
  const parsed = contextSettingsSchema.safeParse(input);
  if (!parsed.success) throw new ContextSettingsError();
  return parsed.data;
}

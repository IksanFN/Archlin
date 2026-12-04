import { z } from 'zod';
import type { ModelManifest } from './embedding';

export interface SearchSettings {
  weights: { fulltext: number; fuzzy: number; semantic: number };
  semanticThreshold: number;
  fuzzyThreshold: number;
  strategyTimeoutMs: number;
  embedding: { model: string; dimensions: 384 };
}

export type SearchSettingsErrorCode = 'invalid_search_settings' | 'embedding_mismatch';

export class SearchSettingsError extends Error {
  override readonly name = 'SearchSettingsError';
  readonly code: SearchSettingsErrorCode;

  constructor(code: SearchSettingsErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export const searchSettingsSchema: z.ZodType<SearchSettings> = z.strictObject({
  weights: z.strictObject({
    fulltext: z.number().min(0).max(2),
    fuzzy: z.number().min(0).max(2),
    semantic: z.number().min(0).max(2),
  }),
  semanticThreshold: z.number().min(0).max(1),
  fuzzyThreshold: z.number().min(0.1).max(1),
  strategyTimeoutMs: z.number().int().min(50).max(5000),
  embedding: z.strictObject({
    model: z.string().min(1),
    dimensions: z.literal(384),
  }),
});

export function parseSearchSettings(input: unknown, manifest: ModelManifest): SearchSettings {
  const parsed = searchSettingsSchema.safeParse(input);
  if (!parsed.success) {
    throw new SearchSettingsError('invalid_search_settings', 'Search settings are invalid');
  }
  if (parsed.data.embedding.model !== manifest.name || parsed.data.embedding.dimensions !== manifest.dimensions) {
    throw new SearchSettingsError('embedding_mismatch', 'Search embedding settings do not match the model manifest');
  }
  return parsed.data;
}

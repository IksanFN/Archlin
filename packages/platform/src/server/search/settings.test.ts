import { describe, expect, it } from 'vitest';
import type { ModelManifest } from './embedding';
import { parseSearchSettings, SearchSettingsError, searchSettingsSchema } from './settings';

const MANIFEST: ModelManifest = {
  name: 'multilingual-e5-small',
  repo: 'Xenova/multilingual-e5-small',
  revision: '0'.repeat(40),
  dtype: 'q8',
  dimensions: 384,
  maxInputTokens: 512,
  files: [
    { path: 'config.json', size: 1, sha256: 'a'.repeat(64) },
    { path: 'tokenizer.json', size: 1, sha256: 'b'.repeat(64) },
    { path: 'tokenizer_config.json', size: 1, sha256: 'c'.repeat(64) },
    { path: 'onnx/model_quantized.onnx', size: 1, sha256: 'd'.repeat(64) },
  ],
};

const raw = {
  weights: { fulltext: 1.0, fuzzy: 0.6, semantic: 1.0 },
  semanticThreshold: 0.8,
  fuzzyThreshold: 0.35,
  strategyTimeoutMs: 300,
  embedding: { model: 'multilingual-e5-small', dimensions: 384 as const },
};

describe('parseSearchSettings', () => {
  it('accepts valid settings and rejects a model that differs from the manifest', () => {
    expect(parseSearchSettings(raw, MANIFEST)).toMatchObject({
      weights: { fuzzy: 0.6 },
      strategyTimeoutMs: 300,
    });
    expect(() => parseSearchSettings({ ...raw, embedding: { model: 'other', dimensions: 384 } }, MANIFEST)).toThrow(
      expect.objectContaining({ code: 'embedding_mismatch' }),
    );
    expect(() => parseSearchSettings({ ...raw, extra: 1 }, MANIFEST)).toThrow(
      expect.objectContaining({ code: 'invalid_search_settings' }),
    );
  });

  it('rejects a manifest whose dimensions differ from the configured 384 dimensions', () => {
    expect(() => parseSearchSettings(raw, { ...MANIFEST, dimensions: 768 })).toThrow(SearchSettingsError);
    expect(() => parseSearchSettings(raw, { ...MANIFEST, dimensions: 768 })).toThrow(
      expect.objectContaining({ code: 'embedding_mismatch' }),
    );
  });

  it('rejects out-of-range weights, thresholds, timeout and dimensions', () => {
    const invalidInputs: unknown[] = [
      { ...raw, weights: { ...raw.weights, fulltext: -0.1 } },
      { ...raw, weights: { ...raw.weights, semantic: 2.1 } },
      { ...raw, weights: { ...raw.weights, extra: 1 } },
      { ...raw, semanticThreshold: -0.01 },
      { ...raw, semanticThreshold: 1.01 },
      { ...raw, fuzzyThreshold: 0.09 },
      { ...raw, fuzzyThreshold: 1.01 },
      { ...raw, strategyTimeoutMs: 49 },
      { ...raw, strategyTimeoutMs: 5001 },
      { ...raw, strategyTimeoutMs: 300.5 },
      { ...raw, embedding: { model: 'multilingual-e5-small', dimensions: 768 } },
    ];
    for (const candidate of invalidInputs) {
      expect(searchSettingsSchema.safeParse(candidate).success).toBe(false);
      expect(() => parseSearchSettings(candidate, MANIFEST)).toThrow(
        expect.objectContaining({ code: 'invalid_search_settings' }),
      );
    }
  });
});

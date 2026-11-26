import { EmbeddingUnavailableError } from '@archlin/platform/server';
import { describe, expect, it } from 'vitest';
import { embeddingProviderContract } from '../contracts';
import { createFakeEmbeddingProvider } from './fake-embedding-provider';

function cosine(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return sum;
}

embeddingProviderContract('fake', async () => {
  const p = createFakeEmbeddingProvider();
  await p.warmUp();
  return p;
});

describe('FakeEmbeddingProvider', () => {
  it('scores shared words above unrelated words', async () => {
    const p = createFakeEmbeddingProvider();
    const [a, b, c] = await p.embedPassages(['rollback postgres migrasi', 'postgres rollback', 'resep rendang']);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(c).toBeDefined();
    if (a === undefined || b === undefined || c === undefined) return;
    expect(cosine(a, b)).toBeGreaterThan(cosine(a, c) + 0.3);
  });

  it('a not ready status makes embedQuery throw embedding_unavailable', async () => {
    const p = createFakeEmbeddingProvider({ status: 'error' });
    await expect(p.embedQuery('x')).rejects.toMatchObject({ code: 'embedding_unavailable' });
  });

  it('counts calls per passage text, folds diacritics, and normalizes empty input', async () => {
    const p = createFakeEmbeddingProvider();
    expect(p.modelKey).toBe('fake@1/fp32');
    expect(p.dimensions).toBe(384);
    expect(p.maxInputTokens).toBe(510);
    expect(p.countTokens('satu dua tiga')).toBe(3);

    const [accented, plain, empty] = await p.embedPassages(['café naïve', 'cafe naive', '   ---   ']);
    expect(accented).toEqual(plain);
    expect(empty?.[0]).toBe(1);
    expect(empty?.slice(1).every((v) => v === 0)).toBe(true);
    expect(p.calls.passages).toBe(3);

    await p.embedQuery('cafe');
    expect(p.calls.queries).toBe(1);
  });

  it('supports idle warmup, status changes, and beforeEmbed hook', async () => {
    const p = createFakeEmbeddingProvider({ status: 'idle' });
    expect(() => p.countTokens('kata')).toThrow(EmbeddingUnavailableError);
    await p.warmUp();
    expect(p.status()).toBe('ready');

    let hookRan = 0;
    p.setBeforeEmbed(async () => {
      hookRan += 1;
    });
    await p.embedPassages(['satu', 'dua']);
    expect(hookRan).toBe(1);

    p.setStatus('off');
    await expect(p.embedQuery('kata')).rejects.toMatchObject({ code: 'embedding_unavailable' });
  });
});

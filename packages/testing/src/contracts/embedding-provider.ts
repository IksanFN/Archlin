import { createDisabledEmbeddingProvider, EmbeddingUnavailableError } from '@archlin/platform/server';
import type { EmbeddingProvider, EmbeddingStatus } from '@archlin/platform/server';
import { beforeAll, describe, expect, it } from 'vitest';

function l2Norm(vector: readonly number[]): number {
  let sum = 0;
  for (const value of vector) sum += value * value;
  return Math.sqrt(sum);
}

// Shared behavioural contract so the local E5 adapter and the test fake never drift apart.
export function embeddingProviderContract(name: string, make: () => Promise<EmbeddingProvider>): void {
  describe(`EmbeddingProvider contract: ${name}`, () => {
    let provider: EmbeddingProvider;
    let initialStatus: EmbeddingStatus;
    let countTokensThrewWhileIdle = false;

    beforeAll(async () => {
      provider = await make();
      initialStatus = provider.status();
      if (initialStatus === 'idle') {
        try {
          provider.countTokens('teks uji');
        } catch (err) {
          countTokensThrewWhileIdle = err instanceof EmbeddingUnavailableError;
        }
        await provider.warmUp();
      }
    });

    it('produces vectors of the declared dimensions', async () => {
      if (provider.status() === 'off') return;
      const query = await provider.embedQuery('catatan migrasi database');
      const [passage] = await provider.embedPassages(['catatan migrasi database']);
      expect(query).toHaveLength(provider.dimensions);
      expect(passage).toHaveLength(provider.dimensions);
    });

    it('produces L2-normalized vectors', async () => {
      if (provider.status() === 'off') return;
      const query = await provider.embedQuery('arsitektur modular monolith');
      const [passage] = await provider.embedPassages(['arsitektur modular monolith']);
      expect(passage).toBeDefined();
      if (passage === undefined) return;
      expect(Math.abs(l2Norm(query) - 1)).toBeLessThanOrEqual(1e-3);
      expect(Math.abs(l2Norm(passage) - 1)).toBeLessThanOrEqual(1e-3);
    });

    it('returns an empty list for embedPassages([])', async () => {
      if (provider.status() === 'off') return;
      expect(await provider.embedPassages([])).toEqual([]);
    });

    it('returns identical vectors for identical inputs', async () => {
      if (provider.status() === 'off') return;
      const a = await provider.embedQuery('pencarian hybrid lokal');
      const b = await provider.embedQuery('pencarian hybrid lokal');
      expect(a).toEqual(b);

      const [p1] = await provider.embedPassages(['pencarian hybrid lokal']);
      const [p2] = await provider.embedPassages(['pencarian hybrid lokal']);
      expect(p1).toEqual(p2);
    });

    it('rejects countTokens before ready when the provider starts idle', () => {
      if (initialStatus !== 'idle') return;
      expect(countTokensThrewWhileIdle).toBe(true);
    });

    it('throws EmbeddingUnavailableError on embedQuery when off', async () => {
      const target = provider.status() === 'off' ? provider : createDisabledEmbeddingProvider(provider.dimensions);
      await expect(target.embedQuery('x')).rejects.toThrow(EmbeddingUnavailableError);
    });
  });
}

import { EmbeddingUnavailableError } from './provider';
import type { EmbeddingProvider } from './provider';

export function createDisabledEmbeddingProvider(dimensions: number): EmbeddingProvider {
  return {
    modelKey: null,
    dimensions,
    maxInputTokens: 0,
    status: () => 'off',
    warmUp: () => Promise.resolve(),
    countTokens() {
      throw new EmbeddingUnavailableError();
    },
    async embedPassages() {
      throw new EmbeddingUnavailableError();
    },
    async embedQuery() {
      throw new EmbeddingUnavailableError();
    },
  };
}

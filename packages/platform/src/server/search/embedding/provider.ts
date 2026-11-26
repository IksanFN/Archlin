import type { EmbeddingStatus } from '../../../contracts';

export type { EmbeddingStatus };

export interface EmbeddingProvider {
  readonly modelKey: string | null;
  readonly dimensions: number;
  readonly maxInputTokens: number;
  status(): EmbeddingStatus;
  warmUp(): Promise<void>;
  countTokens(text: string): number;
  embedPassages(texts: readonly string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

export class EmbeddingUnavailableError extends Error {
  override readonly name = 'EmbeddingUnavailableError';
  readonly code = 'embedding_unavailable' as const;

  constructor(message = 'Embedding provider is unavailable') {
    super(message);
  }
}

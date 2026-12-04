import { createHash } from 'node:crypto';
import type { EmbeddingStatus } from '@archlin/platform/contracts';
import { EmbeddingUnavailableError } from '@archlin/platform/server';
import type { EmbeddingProvider } from '@archlin/platform/server';

const FAKE_DIMENSIONS = 384;
const FAKE_MAX_INPUT_TOKENS = 510;
const FAKE_MODEL_KEY = 'fake@1/fp32';

export interface FakeEmbeddingProviderOptions {
  status?: EmbeddingStatus;
  delayMs?: number;
}

export interface FakeEmbeddingProvider extends EmbeddingProvider {
  setStatus(status: EmbeddingStatus): void;
  setDelay(ms: number): void;
  setBeforeEmbed(hook: (() => Promise<void>) | null): void;
  readonly calls: { passages: number; queries: number };
}

function tokenize(text: string): string[] {
  const normalized = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
}

function fakeVector(text: string): number[] {
  const vector = new Array<number>(FAKE_DIMENSIONS).fill(0);
  const tokens = tokenize(text);

  for (const token of tokens) {
    const digest = createHash('sha256').update(token).digest();
    const index = digest.readUInt16BE(0) % FAKE_DIMENSIONS;
    const sign = (digest.readUInt8(2) & 1) === 0 ? 1 : -1;
    vector[index] = (vector[index] ?? 0) + sign;
  }

  let sumSquares = 0;
  for (const value of vector) sumSquares += value * value;
  const norm = Math.sqrt(sumSquares);
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((value) => value / norm);
}

async function pause(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export function createFakeEmbeddingProvider(options: FakeEmbeddingProviderOptions = {}): FakeEmbeddingProvider {
  let currentStatus: EmbeddingStatus = options.status ?? 'ready';
  let delayMs = options.delayMs ?? 0;
  let beforeEmbed: (() => Promise<void>) | null = null;
  const calls = { passages: 0, queries: 0 };

  function requireReady(): void {
    if (currentStatus !== 'ready') {
      throw new EmbeddingUnavailableError();
    }
  }

  return {
    modelKey: FAKE_MODEL_KEY,
    dimensions: FAKE_DIMENSIONS,
    maxInputTokens: FAKE_MAX_INPUT_TOKENS,
    calls,
    status: () => currentStatus,
    setStatus(status: EmbeddingStatus): void {
      currentStatus = status;
    },
    setDelay(ms: number): void {
      delayMs = ms;
    },
    setBeforeEmbed(hook: (() => Promise<void>) | null): void {
      beforeEmbed = hook;
    },
    async warmUp(): Promise<void> {
      if (currentStatus === 'idle') currentStatus = 'ready';
    },
    countTokens(text: string): number {
      requireReady();
      const trimmed = text.trim();
      return trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
    },
    async embedPassages(texts: readonly string[]): Promise<number[][]> {
      requireReady();
      if (texts.length === 0) return [];
      if (beforeEmbed !== null) await beforeEmbed();
      await pause(delayMs);
      requireReady();
      calls.passages += texts.length;
      return texts.map((text) => fakeVector(text));
    },
    async embedQuery(text: string): Promise<number[]> {
      requireReady();
      await pause(delayMs);
      requireReady();
      calls.queries += 1;
      return fakeVector(text);
    },
  };
}

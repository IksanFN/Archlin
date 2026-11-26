import { join } from 'node:path';
import type { Logger } from '@archlin/kernel';
import type { FeatureExtractionPipeline } from '@huggingface/transformers';
import { modelKeyOf, verifyModelFiles } from './manifest';
import type { ModelManifest } from './manifest';
import { EmbeddingUnavailableError } from './provider';
import type { EmbeddingProvider, EmbeddingStatus } from './provider';

const SPECIAL_TOKEN_RESERVE = 2;

export interface E5LocalEmbeddingProviderDeps {
  modelsDir: string;
  manifest: ModelManifest;
  logger: Logger;
}

function isNumberArray(value: unknown, expectedLength: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === expectedLength &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  );
}

function extractVectors(raw: unknown, expectedCount: number, dimensions: number): number[][] {
  if (!Array.isArray(raw) || raw.length !== expectedCount) {
    throw new Error(`Expected ${expectedCount} embedding vectors`);
  }
  const vectors: number[][] = [];
  for (const row of raw) {
    if (!isNumberArray(row, dimensions)) {
      throw new Error(`Expected embedding vector of dimension ${dimensions}`);
    }
    vectors.push(row);
  }
  return vectors;
}

export function createE5LocalEmbeddingProvider({
  modelsDir,
  manifest,
  logger,
}: E5LocalEmbeddingProviderDeps): EmbeddingProvider {
  const modelKey = modelKeyOf(manifest);
  const dimensions = manifest.dimensions;
  const maxInputTokens = manifest.maxInputTokens - SPECIAL_TOKEN_RESERVE;

  let currentStatus: EmbeddingStatus = 'idle';
  let warmUpPromise: Promise<void> | null = null;
  let extractor: FeatureExtractionPipeline | null = null;

  async function loadModel(): Promise<void> {
    const modelDir = join(modelsDir, ...manifest.repo.split('/'));
    const verified = await verifyModelFiles(modelDir, manifest);
    if (!verified.ok) {
      currentStatus = 'error';
      logger.error({ file: verified.file, reason: verified.reason }, 'embedding model verification failed');
      return;
    }

    try {
      // Dynamic import keeps the platform server barrel light when embeddings are off or unused.
      const { env, pipeline } = await import('@huggingface/transformers');
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.localModelPath = modelsDir;
      env.useFSCache = false;
      env.useBrowserCache = false;

      extractor = await pipeline('feature-extraction', manifest.repo, {
        dtype: manifest.dtype,
        device: 'cpu',
        local_files_only: true,
      });
      currentStatus = 'ready';
    } catch (err) {
      extractor = null;
      currentStatus = 'error';
      logger.error({ err }, 'embedding model failed to load');
    }
  }

  function requireExtractor(): FeatureExtractionPipeline {
    if (currentStatus !== 'ready' || extractor === null) {
      throw new EmbeddingUnavailableError();
    }
    return extractor;
  }

  return {
    modelKey,
    dimensions,
    maxInputTokens,
    status: () => currentStatus,
    warmUp(): Promise<void> {
      if (warmUpPromise !== null) return warmUpPromise;
      currentStatus = 'loading';
      warmUpPromise = loadModel();
      return warmUpPromise;
    },
    countTokens(text: string): number {
      const ready = requireExtractor();
      return ready.tokenizer.encode(text, { add_special_tokens: false }).length;
    },
    async embedPassages(texts: readonly string[]): Promise<number[][]> {
      const ready = requireExtractor();
      if (texts.length === 0) return [];
      const prefixed = texts.map((text) => `passage: ${text}`);
      const tensor = await ready(prefixed, { pooling: 'mean', normalize: true });
      return extractVectors(tensor.tolist(), prefixed.length, dimensions);
    },
    async embedQuery(text: string): Promise<number[]> {
      const ready = requireExtractor();
      const tensor = await ready([`query: ${text}`], { pooling: 'mean', normalize: true });
      const [vector] = extractVectors(tensor.tolist(), 1, dimensions);
      if (vector === undefined) {
        throw new Error('Expected a single query embedding vector');
      }
      return vector;
    },
  };
}

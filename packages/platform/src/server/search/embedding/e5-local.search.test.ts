import { copyFile, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { embeddingProviderContract } from '@archlin/testing/contracts';
import { noopLogger } from '@archlin/testing/fakes';
import { env } from '@huggingface/transformers';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createE5LocalEmbeddingProvider } from './e5-local';
import { parseModelManifest, verifyModelFiles } from './manifest';
import type { ModelManifest } from './manifest';
import { EmbeddingUnavailableError } from './provider';

const DEFAULT_MODELS_DIR = fileURLToPath(new URL('../../../../../../models/cache', import.meta.url));
const MANIFEST_URL = new URL('../../../../../../models/multilingual-e5-small.json', import.meta.url);

const modelsDir = process.env.ARCHLIN_MODELS_DIR ?? DEFAULT_MODELS_DIR;
let manifest: ModelManifest;

function cosine(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return sum;
}

function makeE5() {
  return createE5LocalEmbeddingProvider({ modelsDir, manifest, logger: noopLogger });
}

async function linkOrCopy(src: string, dst: string): Promise<void> {
  try {
    await symlink(src, dst);
  } catch {
    try {
      await link(src, dst);
    } catch {
      await copyFile(src, dst);
    }
  }
}

async function copyModelWithOneFlippedByte(sourceModelsDir: string): Promise<string> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'archlin-e5-corrupt-'));
  const srcBase = join(sourceModelsDir, ...manifest.repo.split('/'));
  const dstBase = join(tempRoot, ...manifest.repo.split('/'));

  for (const file of manifest.files) {
    const src = join(srcBase, ...file.path.split('/'));
    const dst = join(dstBase, ...file.path.split('/'));
    await mkdir(dirname(dst), { recursive: true });
    if (file.path === 'tokenizer_config.json') {
      const bytes = Buffer.from(await readFile(src));
      bytes[0] = (bytes[0] ?? 0) ^ 0x01;
      await writeFile(dst, bytes);
    } else {
      await linkOrCopy(src, dst);
    }
  }
  return tempRoot;
}

beforeAll(async () => {
  const raw: unknown = JSON.parse(await readFile(MANIFEST_URL, 'utf8'));
  manifest = parseModelManifest(raw);
  const verified = await verifyModelFiles(join(modelsDir, ...manifest.repo.split('/')), manifest);
  if (!verified.ok) {
    throw new Error('Run node scripts/fetch-model.mjs first');
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

embeddingProviderContract('e5-local', async () => {
  const p = makeE5();
  await p.warmUp();
  return p;
});

describe('e5-local embedding provider', () => {
  it('loads with network access disabled', async () => {
    // Transformers.js binds globalThis.fetch into env.fetch on first import, so block both.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network disabled in test'));
    const envFetchMock = vi.fn(() => Promise.reject(new Error('network disabled in test')));
    const originalEnvFetch = env.fetch;
    env.fetch = envFetchMock;
    try {
      const p = makeE5();
      await p.warmUp();
      expect(p.status()).toBe('ready');
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(envFetchMock).not.toHaveBeenCalled();
    } finally {
      env.fetch = originalEnvFetch;
      fetchSpy.mockRestore();
    }
  });

  it('a file whose sha256 differs puts the provider in error without loading it', async () => {
    const dir = await copyModelWithOneFlippedByte(modelsDir);
    try {
      const errorSpy = vi.fn();
      const logger = { ...noopLogger, error: errorSpy };
      const p = createE5LocalEmbeddingProvider({ modelsDir: dir, manifest, logger });
      await p.warmUp();
      expect(p.status()).toBe('error');
      expect(() => p.countTokens('x')).toThrow(EmbeddingUnavailableError);
      expect(errorSpy).toHaveBeenCalledWith(
        { file: 'tokenizer_config.json', reason: 'sha256' },
        expect.any(String),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('counts tokens with the model tokenizer, not by characters', async () => {
    const p = makeE5();
    await p.warmUp();
    expect(p.countTokens('rollback')).toBeGreaterThan(0);
    expect(p.countTokens('a'.repeat(400))).toBeLessThan(400);
    expect(p.maxInputTokens).toBe(510);
  });

  it('ranks a paraphrase above an unrelated note', async () => {
    const p = makeE5();
    await p.warmUp();
    const q = await p.embedQuery('cara balikin database setelah migrasi gagal');
    const [hit, miss] = await p.embedPassages([
      'Rollback Postgres 16 setelah migrasi gagal',
      'Resep rendang daging sapi',
    ]);
    expect(hit).toBeDefined();
    expect(miss).toBeDefined();
    if (hit === undefined || miss === undefined) return;
    expect(cosine(q, hit)).toBeGreaterThan(cosine(q, miss));
  });

  it('throws embedding_unavailable before warmUp and reuses the warmUp promise', async () => {
    const p = makeE5();
    expect(p.status()).toBe('idle');
    expect(() => p.countTokens('rollback')).toThrow(EmbeddingUnavailableError);
    await expect(p.embedQuery('rollback')).rejects.toMatchObject({ code: 'embedding_unavailable' });

    const first = p.warmUp();
    const second = p.warmUp();
    expect(second).toBe(first);
    await first;
    expect(p.status()).toBe('ready');
  });
});

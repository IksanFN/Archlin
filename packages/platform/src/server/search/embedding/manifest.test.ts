import { createHash } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDisabledEmbeddingProvider } from './disabled';
import { modelKeyOf, parseModelManifest, verifyModelFiles } from './manifest';
import type { ModelManifest } from './manifest';
import { EmbeddingUnavailableError } from './provider';

const FIXTURE_CONFIG = Buffer.from('{"model_type":"xlm-roberta"}\n', 'utf8');
const FIXTURE_TOKENIZER = Buffer.from('{"version":"1.0"}\n', 'utf8');
const FIXTURE_TOKENIZER_CONFIG = Buffer.from('{"tokenizer_class":"XLMRobertaTokenizer"}\n', 'utf8');
const FIXTURE_ONNX = Buffer.from([0x08, 0x07, 0x12, 0x04, 0x6f, 0x6e, 0x6e, 0x78]);

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const VALID_MANIFEST: ModelManifest = {
  name: 'test-e5-small',
  repo: 'test/test-e5-small',
  revision: '0123456789abcdef0123456789abcdef01234567',
  dtype: 'q8',
  dimensions: 384,
  maxInputTokens: 512,
  files: [
    { path: 'config.json', size: FIXTURE_CONFIG.byteLength, sha256: sha256(FIXTURE_CONFIG) },
    { path: 'tokenizer.json', size: FIXTURE_TOKENIZER.byteLength, sha256: sha256(FIXTURE_TOKENIZER) },
    {
      path: 'tokenizer_config.json',
      size: FIXTURE_TOKENIZER_CONFIG.byteLength,
      sha256: sha256(FIXTURE_TOKENIZER_CONFIG),
    },
    { path: 'onnx/model_quantized.onnx', size: FIXTURE_ONNX.byteLength, sha256: sha256(FIXTURE_ONNX) },
  ],
};

const FIXTURE_BYTES = new Map<string, Buffer>([
  ['config.json', FIXTURE_CONFIG],
  ['tokenizer.json', FIXTURE_TOKENIZER],
  ['tokenizer_config.json', FIXTURE_TOKENIZER_CONFIG],
  ['onnx/model_quantized.onnx', FIXTURE_ONNX],
]);

async function writeFixtureModel(root: string, manifest: ModelManifest): Promise<string> {
  const dir = join(root, ...manifest.repo.split('/'));
  for (const file of manifest.files) {
    const target = join(dir, ...file.path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    const bytes = FIXTURE_BYTES.get(file.path);
    if (bytes === undefined) throw new Error(`missing fixture bytes for ${file.path}`);
    await writeFile(target, bytes);
  }
  return dir;
}

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe('model manifest', () => {
  it('accepts the committed manifest', async () => {
    const raw: unknown = JSON.parse(
      await readFile(new URL('../../../../../../models/multilingual-e5-small.json', import.meta.url), 'utf8'),
    );
    expect(modelKeyOf(parseModelManifest(raw))).toBe('multilingual-e5-small@761b726dd34f/q8');
  });

  it.each([
    'onnx/model.bin',
    'pytorch_model.pt',
    '../escape.json',
    '/abs.onnx',
    '\\abs.onnx',
    'sentencepiece.bpe.model',
  ])('rejects %s', (path) => {
    expect(() =>
      parseModelManifest({
        ...VALID_MANIFEST,
        files: [...VALID_MANIFEST.files, { path, size: 1, sha256: 'a'.repeat(64) }],
      }),
    ).toThrow(expect.objectContaining({ code: 'unsafe_model_file' }));
  });

  it('rejects malformed manifests with invalid_manifest', () => {
    expect(() => parseModelManifest({ ...VALID_MANIFEST, revision: 'not-a-sha' })).toThrow(
      expect.objectContaining({ code: 'invalid_manifest' }),
    );
    expect(() => parseModelManifest({ ...VALID_MANIFEST, dtype: 'fp32' })).toThrow(
      expect.objectContaining({ code: 'invalid_manifest' }),
    );
    expect(() => parseModelManifest({ ...VALID_MANIFEST, extra: true })).toThrow(
      expect.objectContaining({ code: 'invalid_manifest' }),
    );
    expect(() =>
      parseModelManifest({
        ...VALID_MANIFEST,
        files: [VALID_MANIFEST.files[0]],
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_manifest' }));
    expect(() =>
      parseModelManifest({
        ...VALID_MANIFEST,
        files: [...VALID_MANIFEST.files, { path: 'onnx/model_quantized.onnx', size: 1, sha256: 'b'.repeat(64) }],
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_manifest' }));
  });

  it.each(['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'])(
    'rejects a manifest missing %s with invalid_manifest',
    (missingPath) => {
      expect(() =>
        parseModelManifest({
          ...VALID_MANIFEST,
          files: VALID_MANIFEST.files.filter((file) => file.path !== missingPath),
        }),
      ).toThrow(expect.objectContaining({ code: 'invalid_manifest' }));
    },
  );

  it('prefers unsafe_model_file over missing required files', () => {
    expect(() =>
      parseModelManifest({
        ...VALID_MANIFEST,
        files: [{ path: '../escape.json', size: 1, sha256: 'a'.repeat(64) }],
      }),
    ).toThrow(expect.objectContaining({ code: 'unsafe_model_file' }));
  });

  it('verifyModelFiles reports the first missing, short or altered file', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'archlin-manifest-'));
    tempDirs.push(tmp);
    const dir = await writeFixtureModel(tmp, VALID_MANIFEST);

    expect(await verifyModelFiles(dir, VALID_MANIFEST)).toEqual({ ok: true });

    const altered = Buffer.from(FIXTURE_CONFIG);
    altered[0] = (altered[0] ?? 0) ^ 0x01;
    await writeFile(join(dir, 'config.json'), altered);
    expect(await verifyModelFiles(dir, VALID_MANIFEST)).toEqual({ ok: false, file: 'config.json', reason: 'sha256' });

    await writeFile(join(dir, 'config.json'), FIXTURE_CONFIG);
    await appendFile(join(dir, 'config.json'), 'x');
    expect(await verifyModelFiles(dir, VALID_MANIFEST)).toEqual({ ok: false, file: 'config.json', reason: 'size' });

    await unlink(join(dir, 'config.json'));
    expect(await verifyModelFiles(dir, VALID_MANIFEST)).toEqual({ ok: false, file: 'config.json', reason: 'missing' });
  });
});

describe('disabled embedding provider', () => {
  it('stays off and rejects every token and embed call', async () => {
    const provider = createDisabledEmbeddingProvider(384);
    expect(provider.modelKey).toBeNull();
    expect(provider.dimensions).toBe(384);
    expect(provider.status()).toBe('off');
    await expect(provider.warmUp()).resolves.toBeUndefined();
    expect(provider.status()).toBe('off');
    expect(() => provider.countTokens('x')).toThrow(EmbeddingUnavailableError);
    await expect(provider.embedQuery('x')).rejects.toMatchObject({ code: 'embedding_unavailable' });
    await expect(provider.embedPassages(['x'])).rejects.toMatchObject({ code: 'embedding_unavailable' });
    await expect(provider.embedPassages([])).rejects.toMatchObject({ code: 'embedding_unavailable' });
  });
});

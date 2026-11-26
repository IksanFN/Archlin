import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';

export interface ModelManifestFile {
  path: string;
  size: number;
  sha256: string;
}

export interface ModelManifest {
  name: string;
  repo: string;
  revision: string;
  dtype: 'q8';
  dimensions: number;
  maxInputTokens: number;
  files: ModelManifestFile[];
}

export type ModelManifestErrorCode = 'invalid_manifest' | 'unsafe_model_file';

export class ModelManifestError extends Error {
  override readonly name = 'ModelManifestError';
  readonly code: ModelManifestErrorCode;

  constructor(code: ModelManifestErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const UNSAFE_MODEL_FILE_REASON = 'unsafe_model_file';
const REQUIRED_MODEL_FILES = [
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/model_quantized.onnx',
] as const;
const ALLOWED_EXTENSIONS = new Set(['.json', '.onnx']);

function isSafeRelativePath(filePath: string): boolean {
  if (filePath.length === 0) return false;
  if (filePath.startsWith('/') || filePath.startsWith('\\') || /^[A-Za-z]:/.test(filePath)) return false;
  if (filePath.includes('..') || filePath.includes('\\')) return false;
  return filePath.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function isSafeModelFilePath(filePath: string): boolean {
  return isSafeRelativePath(filePath) && ALLOWED_EXTENSIONS.has(extname(filePath));
}

const modelManifestFileSchema = z.strictObject({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export const modelManifestSchema: z.ZodType<ModelManifest> = z
  .strictObject({
    name: z.string().min(1),
    repo: z.string().min(1).refine(isSafeRelativePath, 'repo must be a safe relative path'),
    revision: z.string().regex(/^[0-9a-f]{40}$/),
    dtype: z.literal('q8'),
    dimensions: z.number().int().positive(),
    maxInputTokens: z.number().int().min(3),
    files: z.array(modelManifestFileSchema).min(1),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();

    for (let i = 0; i < data.files.length; i += 1) {
      const file = data.files[i];
      if (file === undefined) continue;
      if (!isSafeModelFilePath(file.path)) {
        ctx.addIssue({
          code: 'custom',
          message: 'model file path is not allowed',
          params: { reason: UNSAFE_MODEL_FILE_REASON },
          path: ['files', i, 'path'],
        });
      }
      if (seen.has(file.path)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate model file path',
          path: ['files', i, 'path'],
        });
      }
      seen.add(file.path);
    }

    for (const requiredPath of REQUIRED_MODEL_FILES) {
      if (!seen.has(requiredPath)) {
        ctx.addIssue({
          code: 'custom',
          message: `manifest must contain ${requiredPath}`,
          path: ['files'],
        });
      }
    }
  });

export function parseModelManifest(input: unknown): ModelManifest {
  const parsed = modelManifestSchema.safeParse(input);
  if (parsed.success) return parsed.data;

  const hasUnsafeFile = parsed.error.issues.some((issue) => {
    if (issue.code !== 'custom' || issue.params === undefined) return false;
    const params: Record<string, unknown> = issue.params;
    return params['reason'] === UNSAFE_MODEL_FILE_REASON;
  });
  if (hasUnsafeFile) {
    throw new ModelManifestError('unsafe_model_file', 'Model manifest contains a disallowed file path');
  }
  throw new ModelManifestError('invalid_manifest', 'Model manifest is invalid');
}

export function modelKeyOf(manifest: ModelManifest): string {
  return `${manifest.name}@${manifest.revision.slice(0, 12)}/${manifest.dtype}`;
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}

export async function verifyModelFiles(
  dir: string,
  manifest: ModelManifest,
): Promise<{ ok: true } | { ok: false; file: string; reason: 'missing' | 'size' | 'sha256' }> {
  for (const file of manifest.files) {
    const filePath = join(dir, ...file.path.split('/'));
    let info;
    try {
      info = await stat(filePath);
    } catch {
      return { ok: false, file: file.path, reason: 'missing' };
    }
    if (!info.isFile()) {
      return { ok: false, file: file.path, reason: 'missing' };
    }
    if (info.size !== file.size) {
      return { ok: false, file: file.path, reason: 'size' };
    }
    let digest: string;
    try {
      digest = await sha256File(filePath);
    } catch {
      return { ok: false, file: file.path, reason: 'missing' };
    }
    if (digest !== file.sha256) {
      return { ok: false, file: file.path, reason: 'sha256' };
    }
  }
  return { ok: true };
}

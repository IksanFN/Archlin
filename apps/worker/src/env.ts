import { isAbsolute } from 'node:path';
import { z } from 'zod';

export type WorkerConfigErrorCode = 'invalid_env' | 'migrator_secret_present';

export class WorkerConfigError extends Error {
  override readonly name = 'WorkerConfigError';
  readonly code: WorkerConfigErrorCode;

  constructor(code: WorkerConfigErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface WorkerEnv {
  databaseUrl: string;
  filesDir: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  embedding: 'e5' | 'off';
  modelsDir: string | null;
}

const isPostgresUrl = (value: string): boolean => {
  try {
    return ['postgres:', 'postgresql:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

const envSchema = z
  .strictObject({
    DATABASE_URL: z.string().refine(isPostgresUrl),
    ARCHLIN_FILES_DIR: z.string().refine(isAbsolute),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    ARCHLIN_EMBEDDING: z.enum(['e5', 'off']).default('e5'),
    ARCHLIN_MODELS_DIR: z.string().refine(isAbsolute).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.ARCHLIN_EMBEDDING === 'e5' && value.ARCHLIN_MODELS_DIR === undefined) {
      ctx.addIssue({ code: 'custom', path: ['ARCHLIN_MODELS_DIR'], message: 'required when ARCHLIN_EMBEDDING is e5' });
    }
  });

// The worker runs as cortex_app. A migrator credential in its environment would defeat the split between the
// process that changes the schema and the ones that only use it (R04), so its mere presence stops the start.
export function loadWorkerEnv(source: Readonly<Record<string, string | undefined>> = process.env): WorkerEnv {
  if (source.MIGRATOR_DATABASE_URL !== undefined) {
    throw new WorkerConfigError('migrator_secret_present', 'MIGRATOR_DATABASE_URL must not be set for the worker process');
  }
  const result = envSchema.safeParse({
    DATABASE_URL: source.DATABASE_URL,
    ARCHLIN_FILES_DIR: source.ARCHLIN_FILES_DIR,
    LOG_LEVEL: source.LOG_LEVEL,
    ARCHLIN_EMBEDDING: source.ARCHLIN_EMBEDDING,
    ARCHLIN_MODELS_DIR: source.ARCHLIN_MODELS_DIR,
  });
  if (!result.success) {
    // Names only: the database url carries a password.
    const names = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new WorkerConfigError('invalid_env', `Invalid worker environment: ${names.join(', ')}`);
  }
  const { data } = result;
  return {
    databaseUrl: data.DATABASE_URL,
    filesDir: data.ARCHLIN_FILES_DIR,
    logLevel: data.LOG_LEVEL,
    embedding: data.ARCHLIN_EMBEDDING,
    modelsDir: data.ARCHLIN_EMBEDDING === 'off' ? null : (data.ARCHLIN_MODELS_DIR ?? null),
  };
}

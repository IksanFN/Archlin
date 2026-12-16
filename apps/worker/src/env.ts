import { isPushPublicKey } from '@archlin/platform/contracts';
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
  // Each null when the channel or the proxy is not configured.
  webPush: { publicKey: string; privateKey: string; subject: string } | null;
  smtp: { host: string; port: number; secure: boolean; user: string | null; pass: string | null; from: string } | null;
  publicOrigin: string | null;
  egressProxy: string | null;
}

const isPostgresUrl = (value: string): boolean => {
  try {
    return ['postgres:', 'postgresql:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

const isUrlWith = (value: string, protocols: readonly string[], accept: (url: URL) => boolean): boolean => {
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) && accept(url);
  } catch {
    return false;
  }
};

// No path or trailing slash: an address is appended to it.
const bareOrigin = z.string().refine((value) => isUrlWith(value, ['http:', 'https:'], (url) => url.origin === value));

const VAPID_KEYS = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'] as const;

// Optional settings: compose passes an unset one as an empty string.
const NOTIFICATION_KEYS = [
  ...VAPID_KEYS,
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_FROM',
  'ARCHLIN_PUBLIC_ORIGIN',
  'ARCHLIN_EGRESS_PROXY',
] as const;

const notificationShape = {
  VAPID_PUBLIC_KEY: z.string().refine(isPushPublicKey).optional(),
  VAPID_PRIVATE_KEY: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  VAPID_SUBJECT: z
    .string()
    .refine((value) => isUrlWith(value, ['mailto:', 'https:'], () => true))
    .optional(),
  SMTP_HOST: z.string().regex(/^[^\s/:]+$/).optional(),
  SMTP_PORT: z
    .string()
    .regex(/^\d{1,5}$/)
    .transform(Number)
    .refine((port) => port >= 1 && port <= 65_535)
    .optional(),
  SMTP_SECURE: z.enum(['0', '1']).optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().regex(/^[^\r\n]+$/).optional(),
  ARCHLIN_PUBLIC_ORIGIN: bareOrigin.optional(),
  ARCHLIN_EGRESS_PROXY: bareOrigin.optional(),
};

const envSchema = z
  .strictObject({
    DATABASE_URL: z.string().refine(isPostgresUrl),
    ARCHLIN_FILES_DIR: z.string().refine(isAbsolute),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    ARCHLIN_EMBEDDING: z.enum(['e5', 'off']).default('e5'),
    ARCHLIN_MODELS_DIR: z.string().refine(isAbsolute).optional(),
    ...notificationShape,
  })
  .superRefine((value, ctx) => {
    if (value.ARCHLIN_EMBEDDING === 'e5' && value.ARCHLIN_MODELS_DIR === undefined) {
      ctx.addIssue({ code: 'custom', path: ['ARCHLIN_MODELS_DIR'], message: 'required when ARCHLIN_EMBEDDING is e5' });
    }
    const need = (name: (typeof NOTIFICATION_KEYS)[number], wanted: boolean) => {
      if (wanted && value[name] === undefined) ctx.addIssue({ code: 'custom', path: [name], message: 'required' });
    };
    const webPush = VAPID_KEYS.some((key) => value[key] !== undefined);
    for (const name of VAPID_KEYS) need(name, webPush);
    need('SMTP_FROM', value.SMTP_HOST !== undefined);
    need('ARCHLIN_PUBLIC_ORIGIN', value.SMTP_HOST !== undefined);
    need('SMTP_PASS', value.SMTP_USER !== undefined);
    need('SMTP_USER', value.SMTP_PASS !== undefined);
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
    ...Object.fromEntries(NOTIFICATION_KEYS.map((name) => [name, source[name] === '' ? undefined : source[name]])),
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
    webPush: webPushOf(data),
    smtp: smtpOf(data),
    publicOrigin: data.ARCHLIN_PUBLIC_ORIGIN ?? null,
    egressProxy: data.ARCHLIN_EGRESS_PROXY ?? null,
  };
}

function webPushOf(data: z.infer<typeof envSchema>): WorkerEnv['webPush'] {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = data;
  if (publicKey === undefined || privateKey === undefined || subject === undefined) return null;
  return { publicKey, privateKey, subject };
}

function smtpOf(data: z.infer<typeof envSchema>): WorkerEnv['smtp'] {
  const { SMTP_HOST: host, SMTP_FROM: from } = data;
  if (host === undefined || from === undefined) return null;
  const secure = data.SMTP_SECURE === '1';
  return {
    host,
    port: data.SMTP_PORT ?? (secure ? 465 : 587),
    secure,
    user: data.SMTP_USER ?? null,
    pass: data.SMTP_PASS ?? null,
    from,
  };
}

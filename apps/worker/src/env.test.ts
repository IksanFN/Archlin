import { createECDH } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadWorkerEnv, WorkerConfigError } from './env';

const DATABASE_URL = 'postgres://cortex_app:secret@127.0.0.1:54329/cortex';
const ARCHLIN_FILES_DIR = join(tmpdir(), 'archlin-files');
const absolute = (name: string): string => resolve(tmpdir(), name);
// Embedding off keeps the tests that are not about it free of a models directory.
const ARCHLIN_EMBEDDING = 'off';

describe('loadWorkerEnv', () => {
  it('reads the database url and defaults the log level to info', () => {
    expect(loadWorkerEnv({ ARCHLIN_EMBEDDING, ARCHLIN_FILES_DIR, DATABASE_URL })).toEqual({
      databaseUrl: DATABASE_URL,
      logLevel: 'info',
      filesDir: ARCHLIN_FILES_DIR,
      embedding: 'off',
      modelsDir: null,
      webPush: null,
      smtp: null,
      publicOrigin: null,
      egressProxy: null,
    });
  });

  it('accepts an explicit log level', () => {
    expect(loadWorkerEnv({ ARCHLIN_EMBEDDING, ARCHLIN_FILES_DIR, DATABASE_URL, LOG_LEVEL: 'warn' }).logLevel).toBe('warn');
  });

  it('refuses to start when the migrator credential is present', () => {
    const attempt = () => loadWorkerEnv({ ARCHLIN_EMBEDDING, ARCHLIN_FILES_DIR, DATABASE_URL, MIGRATOR_DATABASE_URL: 'postgres://cortex_migrator:x@h/db' });
    expect(attempt).toThrow(WorkerConfigError);
    expect(attempt).toThrow(expect.objectContaining({ code: 'migrator_secret_present' }));
  });

  it('refuses an empty migrator variable too: presence is the problem, not the value', () => {
    expect(() => loadWorkerEnv({ ARCHLIN_EMBEDDING, ARCHLIN_FILES_DIR, DATABASE_URL, MIGRATOR_DATABASE_URL: '' })).toThrow(
      expect.objectContaining({ code: 'migrator_secret_present' }),
    );
  });

  it.each([[undefined], ['not a url'], ['http://example.com/db']])('rejects database url %j', (value) => {
    expect(() => loadWorkerEnv({ ARCHLIN_EMBEDDING, ARCHLIN_FILES_DIR, DATABASE_URL: value })).toThrow(expect.objectContaining({ code: 'invalid_env' }));
  });

  it('requires an absolute ARCHLIN_FILES_DIR', () => {
    expect(() => loadWorkerEnv({ ARCHLIN_EMBEDDING, DATABASE_URL, ARCHLIN_FILES_DIR: 'relative/files' })).toThrow(
      expect.objectContaining({ code: 'invalid_env', message: expect.stringContaining('ARCHLIN_FILES_DIR') }),
    );
    expect(() => loadWorkerEnv({ ARCHLIN_EMBEDDING, DATABASE_URL })).toThrow(expect.objectContaining({ code: 'invalid_env' }));
    expect(loadWorkerEnv({ ARCHLIN_EMBEDDING, DATABASE_URL, ARCHLIN_FILES_DIR }).filesDir).toBe(ARCHLIN_FILES_DIR);
  });

  it('rejects an unknown log level', () => {
    expect(() => loadWorkerEnv({ ARCHLIN_EMBEDDING, ARCHLIN_FILES_DIR, DATABASE_URL, LOG_LEVEL: 'verbose' })).toThrow(expect.objectContaining({ code: 'invalid_env' }));
  });

  it('requires an absolute models directory for e5 and rejects fake', () => {
    const base = { DATABASE_URL, ARCHLIN_FILES_DIR };
    expect(() => loadWorkerEnv({ ...base })).toThrow(expect.objectContaining({ code: 'invalid_env' }));
    expect(loadWorkerEnv({ ...base, ARCHLIN_MODELS_DIR: absolute('m') })).toMatchObject({ embedding: 'e5', modelsDir: absolute('m') });
    expect(() => loadWorkerEnv({ ...base, ARCHLIN_MODELS_DIR: 'm' })).toThrow(expect.objectContaining({ code: 'invalid_env' }));
    expect(loadWorkerEnv({ ...base, ARCHLIN_EMBEDDING: 'off' })).toMatchObject({ embedding: 'off', modelsDir: null });
    expect(() => loadWorkerEnv({ ...base, ARCHLIN_EMBEDDING: 'fake' })).toThrow(expect.objectContaining({ code: 'invalid_env' }));
  });

  it('never puts a value in the error message', () => {
    try {
      loadWorkerEnv({ ARCHLIN_EMBEDDING, ARCHLIN_FILES_DIR, DATABASE_URL: 'postgres://cortex_app:hunter2@h/db', LOG_LEVEL: 'nope' });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('hunter2');
    }
  });
});

const BASE = { ARCHLIN_EMBEDDING, ARCHLIN_FILES_DIR, DATABASE_URL };
const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
const VAPID = {
  VAPID_PUBLIC_KEY: ecdh.getPublicKey().toString('base64url'),
  VAPID_PRIVATE_KEY: ecdh.getPrivateKey().toString('base64url').padStart(43, 'A'),
  VAPID_SUBJECT: 'mailto:pemilik@example.com',
};
const SMTP = { SMTP_HOST: 'smtp.example.com', SMTP_FROM: 'Archlin <archlin@example.com>', ARCHLIN_PUBLIC_ORIGIN: 'https://archlin.example' };
const rejects = (source: Record<string, string>, name: string) =>
  expect(() => loadWorkerEnv(source), name).toThrow(expect.objectContaining({ code: 'invalid_env', message: expect.stringContaining(name) }));

describe('loadWorkerEnv notification settings', () => {
  it('reads an unset or empty variable as absent, as compose passes them', () => {
    const empty = Object.fromEntries(
      [...Object.keys(VAPID), ...Object.keys(SMTP), 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'ARCHLIN_EGRESS_PROXY'].map(
        (name) => [name, ''],
      ),
    );
    expect(loadWorkerEnv({ ...BASE, ...empty })).toMatchObject({ webPush: null, smtp: null, publicOrigin: null, egressProxy: null });
  });

  it('reads web push keys only as a complete, well-formed set', () => {
    expect(loadWorkerEnv({ ...BASE, ...VAPID }).webPush).toEqual({
      publicKey: VAPID.VAPID_PUBLIC_KEY,
      privateKey: VAPID.VAPID_PRIVATE_KEY,
      subject: VAPID.VAPID_SUBJECT,
    });
    expect(loadWorkerEnv({ ...BASE, ...VAPID, VAPID_SUBJECT: 'https://archlin.example' }).webPush).not.toBeNull();
    for (const name of Object.keys(VAPID)) rejects({ ...BASE, ...VAPID, [name]: '' }, name);
    rejects({ ...BASE, ...VAPID, VAPID_PUBLIC_KEY: 'pendek' }, 'VAPID_PUBLIC_KEY');
    rejects({ ...BASE, ...VAPID, VAPID_PRIVATE_KEY: 'pendek' }, 'VAPID_PRIVATE_KEY');
    rejects({ ...BASE, ...VAPID, VAPID_SUBJECT: 'http://archlin.example' }, 'VAPID_SUBJECT');
    rejects({ ...BASE, ...VAPID, VAPID_SUBJECT: 'pemilik' }, 'VAPID_SUBJECT');
  });

  it('needs a sender address and the public origin with an SMTP host, and defaults the port by TLS mode', () => {
    expect(loadWorkerEnv({ ...BASE, ...SMTP })).toMatchObject({
      publicOrigin: 'https://archlin.example',
      smtp: { host: 'smtp.example.com', port: 587, secure: false, user: null, pass: null, from: SMTP.SMTP_FROM },
    });
    expect(loadWorkerEnv({ ...BASE, ...SMTP, SMTP_SECURE: '1' }).smtp).toMatchObject({ port: 465, secure: true });
    expect(loadWorkerEnv({ ...BASE, ...SMTP, SMTP_PORT: '2525', SMTP_USER: 'u', SMTP_PASS: 'p' }).smtp).toMatchObject({
      port: 2525,
      user: 'u',
      pass: 'p',
    });
    rejects({ ...BASE, ...SMTP, SMTP_FROM: '' }, 'SMTP_FROM');
    rejects({ ...BASE, ...SMTP, ARCHLIN_PUBLIC_ORIGIN: '' }, 'ARCHLIN_PUBLIC_ORIGIN');
    rejects({ ...BASE, ...SMTP, ARCHLIN_PUBLIC_ORIGIN: 'https://archlin.example/' }, 'ARCHLIN_PUBLIC_ORIGIN');
    rejects({ ...BASE, ...SMTP, SMTP_FROM: 'a@x.id\r\nBcc: b@x.id' }, 'SMTP_FROM');
    rejects({ ...BASE, ...SMTP, SMTP_USER: 'u' }, 'SMTP_PASS');
    rejects({ ...BASE, ...SMTP, SMTP_PASS: 'p' }, 'SMTP_USER');
    rejects({ ...BASE, ...SMTP, SMTP_PORT: '0' }, 'SMTP_PORT');
    rejects({ ...BASE, ...SMTP, SMTP_PORT: '70000' }, 'SMTP_PORT');
    rejects({ ...BASE, ...SMTP, SMTP_SECURE: 'true' }, 'SMTP_SECURE');
  });

  it('takes a proxy as a bare http address', () => {
    expect(loadWorkerEnv({ ...BASE, ARCHLIN_EGRESS_PROXY: 'http://egress:3128' }).egressProxy).toBe('http://egress:3128');
    rejects({ ...BASE, ARCHLIN_EGRESS_PROXY: 'egress:3128' }, 'ARCHLIN_EGRESS_PROXY');
    rejects({ ...BASE, ARCHLIN_EGRESS_PROXY: 'http://egress:3128/path' }, 'ARCHLIN_EGRESS_PROXY');
  });

  it('names the offending variables without their values', () => {
    const attempt = () => loadWorkerEnv({ ...BASE, ...VAPID, VAPID_PRIVATE_KEY: 'rahasia-bocor', ...SMTP, SMTP_USER: 'rahasia-bocor' });
    expect(attempt).toThrow(/VAPID_PRIVATE_KEY/);
    try {
      attempt();
    } catch (error) {
      expect(String(error)).not.toContain('rahasia-bocor');
    }
  });
});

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

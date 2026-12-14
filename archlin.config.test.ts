import { buildCaptureTargets, buildRegistry, systemClock, systemIds } from '@archlin/kernel';
import { platformHandlers, PLATFORM_EVENTS } from '@archlin/platform/server';
import { describe, expect, it } from 'vitest';
import type { CaptureModuleDeps, PeriodicTask, WorkerModuleDeps } from '@archlin/platform/server';
import {
  captureSettings,
  captureTargets,
  collectWorkerTasks,
  contextSettings,
  embeddingManifest,
  migrationSets,
  moduleDrafts,
  modules,
  searchSettings,
} from './archlin.config';

describe('archlin.config', () => {
  it('builds a valid module registry from the configured modules', () => {
    expect(() =>
      buildRegistry(moduleDrafts({ ids: systemIds }), PLATFORM_EVENTS, platformHandlers({ clock: systemClock })),
    ).not.toThrow();
  });

  it('puts platform migrations first', () => {
    expect(migrationSets()[0]?.namespace).toBe('platform');
  });

  it('adds module migrations after platform in module order', () => {
    expect(migrationSets().slice(1).map((s) => s.namespace)).toEqual(modules.map((m) => m.migrations.namespace));
  });

  it('moduleDrafts builds one draft per entry', () => {
    const drafts = moduleDrafts({ ids: systemIds });
    expect(drafts).toHaveLength(modules.length);
    expect(drafts[0]).toMatchObject({
      id: 'kb',
      entityKinds: { page: { label: 'Halaman', icon: 'file-text', treeable: true } },
    });
  });

  it('workerTasks rejects two tasks with the same id', () => {
    const deps = {} as WorkerModuleDeps;
    const probe = (id: string): PeriodicTask => ({ id, intervalMs: 1000, run: async () => undefined });
    expect(() =>
      collectWorkerTasks([{ createWorkerTasks: () => [probe('x')] }, { createWorkerTasks: () => [probe('x')] }], deps),
    ).toThrow('x');
  });

  it('collects the periodic tasks of every module that declares them', () => {
    const deps = {} as WorkerModuleDeps;
    const probe = (id: string): PeriodicTask => ({ id, intervalMs: 1000, run: async () => undefined });
    const tasks = collectWorkerTasks([{ createWorkerTasks: () => [probe('a')] }, {}, { createWorkerTasks: () => [probe('b')] }], deps);
    expect(tasks.map((task) => task.id)).toEqual(['a', 'b']);
  });

  it('collects the capture targets of every module, each inside its module namespace', () => {
    // Building a target touches no dependency; only committing one does.
    const targets = captureTargets({} as CaptureModuleDeps);
    expect(targets.map((target) => target.id)).toEqual(['kb.newPage', 'kb.appendToPage']);
    const moduleIds = moduleDrafts({ ids: systemIds }).map((draft) => draft.id);
    expect(buildCaptureTargets(moduleIds, targets).ids).toEqual(['kb.newPage', 'kb.appendToPage']);
  });

  it('exports the duplicate thresholds of spec 8.3', () => {
    expect(captureSettings).toEqual({ duplicateThresholds: { semantic: 0.92, trigram: 0.8 } });
  });

  // Above the spec 9.4 value on purpose: at 0.80 unrelated notes scored as similar (M6 threshold report).
  it('exports the similar threshold the owner chose', () => {
    expect(contextSettings).toEqual({ similarThreshold: 0.89 });
  });

  it('pins the embedding model to a valid manifest with the dimensions the chunk table stores', () => {
    expect(embeddingManifest).toMatchObject({ name: 'multilingual-e5-small', dtype: 'q8', dimensions: 384 });
  });

  it('exports validated search settings pinned to the embedding manifest', () => {
    expect(searchSettings).toEqual({
      weights: { fulltext: 1.0, fuzzy: 0.6, semantic: 1.0 },
      semanticThreshold: 0.8,
      fuzzyThreshold: 0.35,
      strategyTimeoutMs: 300,
      embedding: { model: embeddingManifest.name, dimensions: 384 },
    });
  });
});

import type { NamespacedMigrations } from '@archlin/db/migrations';
import type { CaptureTarget, ModuleDraft, ModuleServerDeps } from '@archlin/kernel';
import { knowledgeMigrations } from '@archlin/modules-knowledge/migrations';
import { createKnowledgeCaptureTargets, createKnowledgeModule, createKnowledgeWorkerTasks } from '@archlin/modules-knowledge/server';
import { platformMigrations } from '@archlin/platform/migrations';
import { parseCaptureSettings, parseContextSettings, parseModelManifest, parseSearchSettings } from '@archlin/platform/server';
import type { CaptureModuleDeps, CaptureSettings, ContextSettings, ModelManifest, PeriodicTask, SearchSettings, WorkerModuleDeps } from '@archlin/platform/server';
import manifestJson from './models/multilingual-e5-small.json' with { type: 'json' };

// The one model the platform embeds with; apps pick the provider, this pins which files it may load.
export const embeddingManifest: ModelManifest = parseModelManifest(manifestJson);

export const searchSettings: SearchSettings = parseSearchSettings(
  {
    weights: { fulltext: 1.0, fuzzy: 0.6, semantic: 1.0 },
    semanticThreshold: 0.8,
    fuzzyThreshold: 0.35,
    strategyTimeoutMs: 300,
    embedding: { model: 'multilingual-e5-small', dimensions: 384 },
  },
  embeddingManifest,
);

// The top suggestion at or above either score is flagged as a possible duplicate (spec 8.3, 14.5).
export const captureSettings: CaptureSettings = parseCaptureSettings({
  duplicateThresholds: { semantic: 0.92, trigram: 0.8 },
});

// Cosine a page must reach to be listed as similar in meaning (spec 9.4). Not the spec's 0.80: the model scores
// unrelated notes around 0.83 to 0.87, so that value listed five "similar" notes for every one.
export const contextSettings: ContextSettings = parseContextSettings({ similarThreshold: 0.89 });

export interface ArchlinModuleEntry {
  createServer(deps: ModuleServerDeps): ModuleDraft;
  readonly migrations: NamespacedMigrations;
  createWorkerTasks?(deps: WorkerModuleDeps): readonly PeriodicTask[];
  // Built here rather than in the module draft, because committing needs services that exist only after the registry.
  createCaptureTargets?(deps: CaptureModuleDeps): readonly CaptureTarget[];
}

export const modules: readonly ArchlinModuleEntry[] = [
  {
    createServer: createKnowledgeModule,
    migrations: knowledgeMigrations,
    createWorkerTasks: createKnowledgeWorkerTasks,
    createCaptureTargets: createKnowledgeCaptureTargets,
  },
];

export function captureTargets(deps: CaptureModuleDeps): CaptureTarget[] {
  return modules.flatMap((entry) => entry.createCaptureTargets?.(deps) ?? []);
}

export function moduleDrafts(deps: ModuleServerDeps): ModuleDraft[] {
  return modules.map((m) => m.createServer(deps));
}

// Platform first, then modules in the order they are listed above.
export function migrationSets(): readonly NamespacedMigrations[] {
  return [platformMigrations, ...modules.map((m) => m.migrations)];
}

// The worker loops by task id, so two modules sharing one would silently replace each other.
export function collectWorkerTasks(
  entries: readonly Pick<ArchlinModuleEntry, 'createWorkerTasks'>[],
  deps: WorkerModuleDeps,
): PeriodicTask[] {
  const tasks: PeriodicTask[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    for (const task of entry.createWorkerTasks?.(deps) ?? []) {
      if (seen.has(task.id)) throw new Error(`Duplicate periodic task id: ${task.id}`);
      seen.add(task.id);
      tasks.push(task);
    }
  }
  return tasks;
}

export function workerTasks(deps: WorkerModuleDeps): PeriodicTask[] {
  return collectWorkerTasks(modules, deps);
}

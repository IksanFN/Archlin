import '@tanstack/react-start/server-only';
import { qualifiedMigrationNames } from '@archlin/db/migrations';
import { createDatabase, createOwnerUnitOfWork } from '@archlin/db/runtime';
import { buildCaptureTargets, buildRegistry, systemClock, systemIds } from '@archlin/kernel';
import type { CaptureTargetRegistry, Clock, EventPublisher, Logger, ModuleRegistry, OwnerUnitOfWork } from '@archlin/kernel';
import { createKnowledgeApi } from '@archlin/modules-knowledge/server';
import type { KnowledgeApi } from '@archlin/modules-knowledge/server';
import {
  createAccountService,
  createApiTokenService,
  createAuthService,
  createBlobService,
  createBriefingService,
  createCaptureService,
  createContextPanelService,
  createDisabledEmbeddingProvider,
  createE5LocalEmbeddingProvider,
  createEventPublisher,
  createLinkService,
  createLocalDiskStorage,
  createLogger,
  createNotificationSettingsService,
  createPasswordHasher,
  createPushSubscriptionService,
  createReviewScheduleService,
  createSearchIndexer,
  createSearchService,
  createSecretBox,
  createSpaceService,
  createSystemStatusService,
  createTagService,
  createTotp,
  createTreeService,
  createTriggerService,
  platformHandlers,
  PLATFORM_EVENTS,
} from '@archlin/platform/server';
import type {
  AccountService,
  ApiTokenService,
  AuthDeps,
  AuthService,
  BlobService,
  BriefingService,
  CaptureService,
  ContextPanelService,
  EmbeddingProvider,
  FileStorage,
  NotificationSettingsService,
  PushSubscriptionService,
  ReviewScheduleService,
  SearchIndexer,
  SearchService,
  SpaceService,
  SystemStatusService,
  TagService,
  TreeService,
  TriggerService,
} from '@archlin/platform/server';
import type { Kysely } from 'kysely';
import { captureSettings, captureTargets as moduleCaptureTargets, contextSettings, embeddingManifest, migrationSets, moduleDrafts, searchSettings } from '../../../../archlin.config';
import { loadWebEnv } from './env';
import type { WebEnv } from './env';
import { createControllableClock, createEmbeddingSwitch } from './test-mode';
import type { ControllableClock, EmbeddingSwitch } from './test-mode';

export interface WebContainer {
  env: WebEnv;
  logger: Logger;
  db: Kysely<unknown>;
  uow: OwnerUnitOfWork;
  clock: Clock;
  testClock: ControllableClock | null;
  registry: ModuleRegistry;
  publisher: EventPublisher;
  spaces: SpaceService;
  tree: TreeService;
  tags: TagService;
  files: FileStorage;
  blobs: BlobService;
  embedding: EmbeddingProvider;
  embeddingSwitch: EmbeddingSwitch | null;
  searchIndexer: SearchIndexer;
  search: SearchService;
  systemStatus: SystemStatusService;
  knowledge: KnowledgeApi;
  captureTargets: CaptureTargetRegistry;
  capture: CaptureService;
  apiTokens: ApiTokenService;
  schedules: ReviewScheduleService;
  briefing: BriefingService;
  triggers: TriggerService;
  contextPanel: ContextPanelService;
  notificationSettings: NotificationSettingsService;
  pushSubscriptions: PushSubscriptionService;
  auth: AuthService;
  account: AccountService;
  expectedMigrations: readonly string[];
}

function createEmbeddingProvider(env: WebEnv, logger: Logger): EmbeddingProvider {
  if (env.embedding === 'off' || env.modelsDir === null) return createDisabledEmbeddingProvider(embeddingManifest.dimensions);
  return createE5LocalEmbeddingProvider({ modelsDir: env.modelsDir, manifest: embeddingManifest, logger });
}

function buildContainer(): WebContainer {
  // Validation also enforces the boot guards: no migrator secret, and no test mode in production (K8).
  const env = loadWebEnv(process.env);
  const logger = createLogger({ level: env.logLevel, service: 'web' });
  const db = createDatabase({
    connectionString: env.databaseUrl,
    applicationName: 'archlin-web',
    onPoolError: (err) => logger.error({ err }, 'database pool error'),
  });
  const uow = createOwnerUnitOfWork(db);
  const testClock = env.testMode ? createControllableClock(new Date()) : null;
  const clock = testClock ?? systemClock;
  const registry = buildRegistry(moduleDrafts({ ids: systemIds }), PLATFORM_EVENTS, platformHandlers({ clock }));
  const publisher = createEventPublisher({ registry, ids: systemIds, clock });
  const spaces = createSpaceService({ registry, ids: systemIds, clock });
  const tree = createTreeService({ registry, publisher, clock, ids: systemIds });
  const tags = createTagService({ tree, ids: systemIds, clock });
  const files = createLocalDiskStorage(env.filesDir);
  const blobs = createBlobService({ registry, files, clock });
  const links = createLinkService({ registry, ids: systemIds, clock });
  const baseEmbedding = createEmbeddingProvider(env, logger);
  const embeddingSwitch = env.testMode ? createEmbeddingSwitch(baseEmbedding) : null;
  const embedding: EmbeddingProvider = embeddingSwitch ?? baseEmbedding;
  // Loading takes seconds, so the first request starts warm-up in the background while /health reports loading.
  void embedding.warmUp().catch((err: unknown) => {
    const errorCode =
      typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : 'unknown';
    logger.error({ errorCode, err }, 'embedding warm-up failed');
  });
  const searchIndexer = createSearchIndexer({ registry, clock });
  const search = createSearchService({ uow, registry, provider: embedding, settings: searchSettings, clock, ids: systemIds, logger });
  const systemStatus = createSystemStatusService({ uow, provider: embedding, indexer: searchIndexer, clock });
  const schedules = createReviewScheduleService({ clock, ids: systemIds });
  const moduleDeps = { tree, tags, links, blobs, search: searchIndexer, publisher, schedules, clock, ids: systemIds };
  const knowledge = createKnowledgeApi(moduleDeps);
  const captureTargets = buildCaptureTargets(
    registry.moduleIds,
    moduleCaptureTargets(moduleDeps),
  );
  const capture = createCaptureService({
    uow,
    blobs,
    targets: captureTargets,
    registry,
    search,
    settings: captureSettings,
    clock,
    ids: systemIds,
    logger,
  });
  const apiTokens = createApiTokenService({ uow, clock, ids: systemIds, logger });
  const briefing = createBriefingService({ uow, registry, clock, ids: systemIds, logger });
  const triggers = createTriggerService({ clock, ids: systemIds });
  const contextPanel = createContextPanelService({ uow, registry, provider: embedding, settings: contextSettings, logger });
  const notificationSettings = createNotificationSettingsService({ clock });
  const pushSubscriptions = createPushSubscriptionService({ clock, ids: systemIds });

  const authDeps: AuthDeps = {
    db,
    uow,
    clock,
    ids: systemIds,
    hasher: createPasswordHasher(),
    totp: createTotp(),
    secretBox: createSecretBox(env.totpEncKey),
    logger,
    setupToken: env.setupToken,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    publisher,
  };

  return {
    env,
    logger,
    db,
    uow,
    clock,
    testClock,
    registry,
    publisher,
    spaces,
    tree,
    tags,
    files,
    blobs,
    embedding,
    embeddingSwitch,
    searchIndexer,
    search,
    systemStatus,
    knowledge,
    captureTargets,
    capture,
    apiTokens,
    schedules,
    briefing,
    triggers,
    contextPanel,
    notificationSettings,
    pushSubscriptions,
    auth: createAuthService(authDeps),
    account: createAccountService(authDeps),
    expectedMigrations: qualifiedMigrationNames(migrationSets()),
  };
}

let instance: WebContainer | undefined;

export function getContainer(): WebContainer {
  instance ??= buildContainer();
  return instance;
}

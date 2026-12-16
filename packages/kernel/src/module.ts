import type { ContextSource } from './context';
import type { EventDefinition, EventEnvelope } from './events';
import type { Ids } from './ids';
import type { BriefingSectionDefinition, ResurfacingStrategy } from './resurfacing';
import type { PlatformHandlerFactory, SearchProvider } from './search';
import type { WriteTx } from './uow';

export interface ModuleServerDeps {
  readonly ids: Ids;
}

export interface EntityKindDraft {
  readonly label: string;
  readonly icon: string;
  readonly treeable: boolean;
  readonly search?: SearchProvider;
}

export interface EventHandlerDraft<TPayload = unknown> {
  readonly id: string;
  readonly event: EventDefinition<TPayload>;
  readonly mode: 'sync' | 'async';
  // Method syntax keeps the parameter bivariant, so a handler for a concrete payload fits EventHandlerDraft<unknown>.
  handle(event: EventEnvelope<TPayload>, tx: WriteTx): Promise<void>;
}

// A column that holds a blob digest. The platform reads it to decide whether a stored file is still referenced.
export interface BlobReferenceDraft {
  readonly table: string;
  readonly column: string;
}

export interface BlobReference extends BlobReferenceDraft {
  readonly moduleId: string;
}

export interface ModuleDraft {
  readonly id: string;
  readonly blobReferences?: readonly BlobReferenceDraft[];
  readonly entityKinds?: Readonly<Record<string, EntityKindDraft>>;
  readonly events?: readonly EventDefinition<unknown>[];
  readonly eventHandlers?: readonly EventHandlerDraft<unknown>[];
  readonly resurfacingStrategies?: readonly ResurfacingStrategy[];
  readonly briefingSections?: readonly BriefingSectionDefinition[];
  readonly contextSources?: readonly ContextSource[];
}

export interface EntityKindDefinition extends EntityKindDraft {
  readonly kind: string;
  readonly module: string;
}

export interface EventHandlerDefinition {
  readonly id: string;
  readonly moduleId: string;
  readonly event: EventDefinition<unknown>;
  readonly mode: 'sync' | 'async';
  handle(event: EventEnvelope<unknown>, tx: WriteTx): Promise<void>;
}

export interface ModuleRegistry {
  readonly moduleIds: readonly string[];
  // Full kind names that appear in the tree, in registration order.
  readonly treeableKinds: readonly string[];
  // Full kind names that carry a search provider, in registration order.
  readonly searchableKinds: readonly string[];
  readonly blobReferences: readonly BlobReference[];
  // Module contributions in registration order; platform's own are not listed here.
  readonly resurfacingStrategies: readonly ResurfacingStrategy[];
  readonly briefingSections: readonly BriefingSectionDefinition[];
  readonly contextSources: readonly ContextSource[];
  entityKind(kind: string): EntityKindDefinition | undefined;
  searchProviderFor(kind: string): SearchProvider | undefined;
  event(type: string): EventDefinition<unknown> | undefined;
  syncHandlersFor(type: string): readonly EventHandlerDefinition[];
  asyncHandlersFor(type: string): readonly EventHandlerDefinition[];
  handler(id: string): EventHandlerDefinition | undefined;
}

export type RegistryErrorCode =
  | 'invalid_module_id'
  | 'reserved_module_id'
  | 'duplicate_module_id'
  | 'invalid_local_name'
  | 'event_namespace_mismatch'
  | 'duplicate_event_type'
  | 'unknown_event'
  | 'duplicate_handler_id'
  | 'invalid_blob_reference'
  | 'invalid_capture_target'
  | 'duplicate_capture_target'
  | 'invalid_contribution_id'
  | 'duplicate_contribution_id'
  | 'unknown_section'
  | 'invalid_section_order';

export class RegistryError extends Error {
  override readonly name = 'RegistryError';
  readonly code: RegistryErrorCode;

  constructor(code: RegistryErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function defineHandler<TPayload>(draft: EventHandlerDraft<TPayload>): EventHandlerDraft<TPayload> {
  return draft;
}

// `const` keeps literal types of the draft; the draft itself is returned unchanged.
export function defineModule<const T extends ModuleDraft>(draft: T): T {
  return draft;
}

const MODULE_ID_PART = '[a-z][a-z0-9]{1,15}';
const LOCAL_NAME_PART = '[a-z][a-zA-Z0-9]{0,47}';
const MODULE_ID = new RegExp(`^${MODULE_ID_PART}$`);
const LOCAL_NAME = new RegExp(`^${LOCAL_NAME_PART}$`);
// Built from the same parts, so the patterns clients validate requests with cannot drift from registration.
export const CONTRIBUTION_ID_PATTERN = new RegExp(`^${MODULE_ID_PART}\\.${LOCAL_NAME_PART}$`);
export const CAPTURE_TARGET_ID_PATTERN = CONTRIBUTION_ID_PATTERN;
const SECTION_ORDER_MAX = 1000;
const RESERVED_MODULE_IDS: ReadonlySet<string> = new Set(['platform', 'core', 'kernel', 'system', 'pgboss']);
const BLOB_COLUMN = /^[a-z][a-z0-9_]{0,48}$/;
const PLATFORM_EVENT_PREFIXES = ['platform.', 'entity.'] as const;

const NO_HANDLERS: readonly EventHandlerDefinition[] = Object.freeze([]);

function assertLocalName(name: string, what: string, moduleId: string): void {
  if (!LOCAL_NAME.test(name)) {
    throw new RegistryError('invalid_local_name', `Module "${moduleId}": ${what} "${name}" must match ${LOCAL_NAME}.`);
  }
}

function assertModuleId(id: string, seen: ReadonlySet<string>): void {
  if (!MODULE_ID.test(id)) {
    throw new RegistryError('invalid_module_id', `Module id "${id}" must match ${MODULE_ID}.`);
  }
  if (RESERVED_MODULE_IDS.has(id)) {
    throw new RegistryError('reserved_module_id', `Module id "${id}" is reserved.`);
  }
  if (seen.has(id)) {
    throw new RegistryError('duplicate_module_id', `Module id "${id}" is registered twice.`);
  }
}

// Ids are unique per contribution type, so a strategy may share its name with the section it fills.
function claimContributionId(id: string, what: string, moduleId: string, taken: Set<string>): void {
  if (!CONTRIBUTION_ID_PATTERN.test(id) || !id.startsWith(`${moduleId}.`)) {
    throw new RegistryError('invalid_contribution_id', `Module "${moduleId}": ${what} id "${id}" must be "${moduleId}.<name>".`);
  }
  if (taken.has(id)) {
    throw new RegistryError('duplicate_contribution_id', `Module "${moduleId}": ${what} "${id}" is registered twice.`);
  }
  taken.add(id);
}

// Validates every draft and builds an immutable lookup. Any failure throws, so the app does not start (spec 5.6).
export function buildRegistry(
  modules: readonly ModuleDraft[],
  platformEvents: readonly EventDefinition<unknown>[] = [],
  platformHandlers?: PlatformHandlerFactory,
): ModuleRegistry {
  const moduleIds = new Set<string>();
  const kinds = new Map<string, EntityKindDefinition>();
  const treeableKinds: string[] = [];
  const searchableKinds: string[] = [];
  const blobReferences: BlobReference[] = [];
  const resurfacingStrategies: ResurfacingStrategy[] = [];
  const briefingSections: BriefingSectionDefinition[] = [];
  const contextSources: ContextSource[] = [];
  const strategyIds = new Set<string>();
  const sectionIds = new Set<string>();
  const sourceIds = new Set<string>();
  const events = new Map<string, EventDefinition<unknown>>();
  const handlers = new Map<string, EventHandlerDefinition>();
  const syncByEvent = new Map<string, EventHandlerDefinition[]>();
  const asyncByEvent = new Map<string, EventHandlerDefinition[]>();

  const addEvent = (event: EventDefinition<unknown>, owner: string): void => {
    if (events.has(event.type)) {
      throw new RegistryError('duplicate_event_type', `${owner}: event type "${event.type}" is registered twice.`);
    }
    events.set(event.type, event);
  };

  for (const event of platformEvents) {
    if (!PLATFORM_EVENT_PREFIXES.some((prefix) => event.type.startsWith(prefix))) {
      throw new RegistryError(
        'event_namespace_mismatch',
        `Platform event "${event.type}" must start with one of: ${PLATFORM_EVENT_PREFIXES.join(', ')}`,
      );
    }
    addEvent(event, 'Platform');
  }

  // Pass 1 registers every module's ids, kinds and events, so a handler may refer to an event
  // declared by a module that appears later in the list.
  for (const draft of modules) {
    assertModuleId(draft.id, moduleIds);
    moduleIds.add(draft.id);

    for (const [local, kind] of Object.entries(draft.entityKinds ?? {})) {
      assertLocalName(local, 'entity kind', draft.id);
      const full = `${draft.id}.${local}`;
      kinds.set(full, Object.freeze({ ...kind, kind: full, module: draft.id }));
      if (kind.treeable) treeableKinds.push(full);
      if (kind.search !== undefined) searchableKinds.push(full);
    }

    // These names become identifiers in the platform's garbage collection query, so they are held to a strict shape.
    const tablePattern = new RegExp(`^${draft.id}_[a-z0-9_]{1,48}$`);
    for (const reference of draft.blobReferences ?? []) {
      if (!tablePattern.test(reference.table) || !BLOB_COLUMN.test(reference.column)) {
        throw new RegistryError(
          'invalid_blob_reference',
          `Module "${draft.id}": blob reference "${reference.table}.${reference.column}" must use a table named "${draft.id}_<name>" and a plain column name.`,
        );
      }
      blobReferences.push(Object.freeze({ moduleId: draft.id, table: reference.table, column: reference.column }));
    }

    for (const event of draft.events ?? []) {
      if (!event.type.startsWith(`${draft.id}.`)) {
        throw new RegistryError(
          'event_namespace_mismatch',
          `Module "${draft.id}": event "${event.type}" must start with "${draft.id}.".`,
        );
      }
      addEvent(event, `Module "${draft.id}"`);
    }

    for (const section of draft.briefingSections ?? []) {
      claimContributionId(section.id, 'briefing section', draft.id, sectionIds);
      if (!Number.isInteger(section.order) || section.order < 0 || section.order > SECTION_ORDER_MAX) {
        throw new RegistryError(
          'invalid_section_order',
          `Module "${draft.id}": section "${section.id}" needs a whole order from 0 to ${SECTION_ORDER_MAX}.`,
        );
      }
      briefingSections.push(section);
    }

    const ownSections = new Set((draft.briefingSections ?? []).map((section) => section.id));
    for (const strategy of draft.resurfacingStrategies ?? []) {
      claimContributionId(strategy.id, 'resurfacing strategy', draft.id, strategyIds);
      if (strategy.sections.length === 0 || !strategy.sections.every((id) => ownSections.has(id))) {
        throw new RegistryError(
          'unknown_section',
          `Module "${draft.id}": strategy "${strategy.id}" must name at least one section and only sections of its module.`,
        );
      }
      resurfacingStrategies.push(strategy);
    }

    for (const source of draft.contextSources ?? []) {
      claimContributionId(source.id, 'context source', draft.id, sourceIds);
      contextSources.push(source);
    }
  }

  const registerHandler = (handlerDraft: EventHandlerDraft<unknown>, moduleId: string): void => {
    assertLocalName(handlerDraft.id, 'handler', moduleId);
    const id = `${moduleId}.${handlerDraft.id}`;
    if (handlers.has(id)) {
      throw new RegistryError('duplicate_handler_id', `Handler "${id}" is registered twice.`);
    }
    if (!events.has(handlerDraft.event.type)) {
      throw new RegistryError('unknown_event', `Handler "${id}" refers to unregistered event "${handlerDraft.event.type}".`);
    }

    const definition: EventHandlerDefinition = Object.freeze({
      id,
      moduleId,
      event: handlerDraft.event,
      mode: handlerDraft.mode,
      handle: (event: EventEnvelope<unknown>, tx: WriteTx) => handlerDraft.handle(event, tx),
    });
    handlers.set(id, definition);

    const byEvent = handlerDraft.mode === 'sync' ? syncByEvent : asyncByEvent;
    const list = byEvent.get(handlerDraft.event.type) ?? [];
    list.push(definition);
    byEvent.set(handlerDraft.event.type, list);
  };

  const frozenTreeableKinds = Object.freeze(treeableKinds);
  const frozenSearchableKinds = Object.freeze(searchableKinds);
  const entityKind = (kind: string) => kinds.get(kind);
  const searchProviderFor = (kind: string) => kinds.get(kind)?.search;

  // Platform handlers go first: sync handlers run in registration order, and module handlers
  // that read the keyword index expect the platform to have updated it already.
  for (const handlerDraft of platformHandlers?.({
    entityKind,
    treeableKinds: frozenTreeableKinds,
    searchableKinds: frozenSearchableKinds,
    searchProviderFor,
  }) ?? []) {
    registerHandler(handlerDraft, 'platform');
  }

  for (const draft of modules) {
    for (const handlerDraft of draft.eventHandlers ?? []) registerHandler(handlerDraft, draft.id);
  }

  for (const list of [...syncByEvent.values(), ...asyncByEvent.values()]) Object.freeze(list);

  return Object.freeze({
    moduleIds: Object.freeze([...moduleIds]),
    treeableKinds: frozenTreeableKinds,
    searchableKinds: frozenSearchableKinds,
    blobReferences: Object.freeze(blobReferences),
    resurfacingStrategies: Object.freeze(resurfacingStrategies),
    briefingSections: Object.freeze(briefingSections),
    contextSources: Object.freeze(contextSources),
    entityKind,
    searchProviderFor,
    event: (type: string) => events.get(type),
    syncHandlersFor: (type: string) => syncByEvent.get(type) ?? NO_HANDLERS,
    asyncHandlersFor: (type: string) => asyncByEvent.get(type) ?? NO_HANDLERS,
    handler: (id: string) => handlers.get(id),
  });
}

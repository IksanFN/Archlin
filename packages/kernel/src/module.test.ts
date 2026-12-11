import { describe, expect, it } from 'vitest';
import { defineContextSource } from './context';
import { defineEvent } from './events';
import { buildRegistry, defineHandler, defineModule, RegistryError } from './module';
import { defineResurfacingStrategy } from './resurfacing';
import type { SearchProvider } from './search';
import type { OwnerId, WriteTx } from './uow';

const anySchema = { parse: (value: unknown) => value };
const eventOf = (type: string) => defineEvent({ type, schemaVersion: 1, payload: anySchema });
const pinged = eventOf('fixture.pinged');
const ponged = eventOf('fixture.ponged');
const entityCreated = eventOf('entity.created');

const handler = (id: string, mode: 'sync' | 'async', event = pinged) =>
  defineHandler({ id, event, mode, handle: async () => {} });

describe('module registry', () => {
  it('derives namespaced kinds from local names', () => {
    const registry = buildRegistry([
      defineModule({ id: 'kb', entityKinds: { page: { label: 'Halaman', icon: 'file', treeable: true } } }),
    ]);
    expect(registry.entityKind('kb.page')).toMatchObject({ kind: 'kb.page', module: 'kb', treeable: true });
  });

  it('treeableKinds lists only treeable kinds of every module', () => {
    const registry = buildRegistry([
      defineModule({
        id: 'alpha',
        entityKinds: {
          page: { label: 'P', icon: 'x', treeable: true },
          file: { label: 'F', icon: 'x', treeable: false },
        },
      }),
      defineModule({ id: 'beta', entityKinds: { card: { label: 'C', icon: 'x', treeable: true } } }),
    ]);
    expect(registry.treeableKinds).toEqual(['alpha.page', 'beta.card']);
    expect(Object.isFrozen(registry.treeableKinds)).toBe(true);
  });

  it('lists the blob references of every module with their module id', () => {
    const registry = buildRegistry([
      defineModule({ id: 'alpha', blobReferences: [{ table: 'alpha_files', column: 'blob_sha256' }] }),
      defineModule({ id: 'beta' }),
    ]);
    expect(registry.blobReferences).toEqual([{ moduleId: 'alpha', table: 'alpha_files', column: 'blob_sha256' }]);
    expect(Object.isFrozen(registry.blobReferences)).toBe(true);
  });

  it('registry rejects a blob reference outside the module namespace', () => {
    expect(() =>
      buildRegistry([defineModule({ id: 'alpha', blobReferences: [{ table: 'blobs', column: 'sha256' }] })]),
    ).toThrow(expect.objectContaining({ code: 'invalid_blob_reference' }));
    expect(() =>
      buildRegistry([defineModule({ id: 'alpha', blobReferences: [{ table: 'alphabet_files', column: 'sha' }] })]),
    ).toThrow(expect.objectContaining({ code: 'invalid_blob_reference' }));
  });

  it('registry rejects a blob reference column that is not a plain identifier', () => {
    for (const column of ['Sha', 'sha-256', 'sha; drop table x', '']) {
      expect(() =>
        buildRegistry([defineModule({ id: 'alpha', blobReferences: [{ table: 'alpha_files', column }] })]),
      ).toThrow(expect.objectContaining({ code: 'invalid_blob_reference' }));
    }
  });

  it('returns undefined for unknown kinds, events and handlers', () => {
    const registry = buildRegistry([defineModule({ id: 'fixture' })]);
    expect(registry.entityKind('fixture.nothing')).toBeUndefined();
    expect(registry.event('fixture.nothing')).toBeUndefined();
    expect(registry.handler('fixture.nothing')).toBeUndefined();
  });

  it('rejects an event outside the module namespace', () => {
    const pinged = eventOf('other.pinged');
    expect(() => buildRegistry([defineModule({ id: 'kb', events: [pinged] })])).toThrow(
      expect.objectContaining({ code: 'event_namespace_mismatch' }),
    );
  });

  it('does not treat a longer module id as a namespace prefix', () => {
    expect(() => buildRegistry([defineModule({ id: 'kb', events: [eventOf('kbx.pinged')] })])).toThrow(
      expect.objectContaining({ code: 'event_namespace_mismatch' }),
    );
  });

  it.each(['Knowledge', 'k', 'kb-x', 'a'.repeat(17), '1kb'])('rejects module id %s', (id) => {
    expect(() => buildRegistry([defineModule({ id })])).toThrow(expect.objectContaining({ code: 'invalid_module_id' }));
  });

  it('accepts module ids at the length boundaries', () => {
    const registry = buildRegistry([defineModule({ id: 'kb' }), defineModule({ id: 'a'.repeat(16) })]);
    expect(registry.moduleIds).toEqual(['kb', 'a'.repeat(16)]);
  });

  it.each(['platform', 'core', 'kernel', 'system', 'pgboss'])('rejects reserved module id %s', (id) => {
    expect(() => buildRegistry([defineModule({ id })])).toThrow(expect.objectContaining({ code: 'reserved_module_id' }));
  });

  it('rejects duplicate module ids', () => {
    expect(() => buildRegistry([defineModule({ id: 'kb' }), defineModule({ id: 'kb' })])).toThrow(
      expect.objectContaining({ code: 'duplicate_module_id' }),
    );
  });

  it.each(['Page', 'page-x', '1page', '', 'a'.repeat(49)])('rejects entity kind local name %j', (name) => {
    const draft = defineModule({ id: 'kb', entityKinds: { [name]: { label: 'x', icon: 'x', treeable: false } } });
    expect(() => buildRegistry([draft])).toThrow(expect.objectContaining({ code: 'invalid_local_name' }));
  });

  it('rejects a handler with an invalid local name', () => {
    const draft = defineModule({ id: 'fixture', events: [pinged], eventHandlers: [handler('record-ping', 'sync')] });
    expect(() => buildRegistry([draft])).toThrow(expect.objectContaining({ code: 'invalid_local_name' }));
  });

  it('rejects an event type declared twice by one module', () => {
    expect(() => buildRegistry([defineModule({ id: 'fixture', events: [pinged, pinged] })])).toThrow(
      expect.objectContaining({ code: 'duplicate_event_type' }),
    );
  });

  it('accepts platform events in the platform or entity namespace', () => {
    const loggedIn = eventOf('platform.loggedIn');
    const registry = buildRegistry([], [entityCreated, loggedIn]);
    expect(registry.event('entity.created')).toBe(entityCreated);
    expect(registry.event('platform.loggedIn')).toBe(loggedIn);
  });

  it('rejects a platform event outside the platform and entity namespaces', () => {
    expect(() => buildRegistry([], [eventOf('kb.pinged')])).toThrow(
      expect.objectContaining({ code: 'event_namespace_mismatch' }),
    );
  });

  it('rejects a platform event type registered twice', () => {
    expect(() => buildRegistry([], [entityCreated, entityCreated])).toThrow(
      expect.objectContaining({ code: 'duplicate_event_type' }),
    );
  });

  it('rejects handlers for unregistered events', () => {
    const draft = defineModule({ id: 'fixture', eventHandlers: [handler('recordPing', 'sync')] });
    expect(() => buildRegistry([draft])).toThrow(expect.objectContaining({ code: 'unknown_event' }));
  });

  it('lets a module handle a platform event or the event of another module', () => {
    const emitter = defineModule({ id: 'emitter', events: [eventOf('emitter.done')] });
    const listener = defineModule({
      id: 'listener',
      eventHandlers: [
        handler('onCreated', 'async', entityCreated),
        handler('onDone', 'sync', eventOf('emitter.done')),
      ],
    });
    const registry = buildRegistry([emitter, listener], [entityCreated]);
    expect(registry.asyncHandlersFor('entity.created').map((h) => h.id)).toEqual(['listener.onCreated']);
    expect(registry.syncHandlersFor('emitter.done').map((h) => h.id)).toEqual(['listener.onDone']);
  });

  it('separates sync and async handlers per event type', () => {
    const draft = defineModule({
      id: 'fixture',
      events: [pinged, ponged],
      eventHandlers: [
        handler('indexPing', 'sync'),
        handler('relayPing', 'async'),
        handler('indexPong', 'sync', ponged),
        handler('auditPing', 'sync'),
      ],
    });
    const registry = buildRegistry([draft]);
    expect(registry.syncHandlersFor('fixture.pinged').map((h) => h.id)).toEqual(['fixture.indexPing', 'fixture.auditPing']);
    expect(registry.asyncHandlersFor('fixture.pinged').map((h) => h.id)).toEqual(['fixture.relayPing']);
    expect(registry.syncHandlersFor('fixture.ponged').map((h) => h.id)).toEqual(['fixture.indexPong']);
    expect(registry.asyncHandlersFor('fixture.ponged')).toEqual([]);
    expect(registry.syncHandlersFor('fixture.unknown')).toEqual([]);
  });

  it('qualifies handler ids with the module id', () => {
    const draft = defineModule({ id: 'fixture', events: [pinged], eventHandlers: [handler('recordPing', 'async')] });
    const registry = buildRegistry([draft]);
    expect(registry.handler('fixture.recordPing')).toMatchObject({
      id: 'fixture.recordPing',
      moduleId: 'fixture',
      mode: 'async',
    });
    expect(registry.handler('recordPing')).toBeUndefined();
  });

  it('rejects duplicate handler ids within a module', () => {
    const draft = defineModule({
      id: 'fixture',
      events: [pinged, ponged],
      eventHandlers: [handler('record', 'sync'), handler('record', 'async', ponged)],
    });
    expect(() => buildRegistry([draft])).toThrow(expect.objectContaining({ code: 'duplicate_handler_id' }));
  });

  it('allows the same local handler name in different modules', () => {
    const make = (id: string) => defineModule({ id, eventHandlers: [handler('record', 'async', entityCreated)] });
    const registry = buildRegistry([make('alpha'), make('beta')], [entityCreated]);
    expect(registry.asyncHandlersFor('entity.created').map((h) => h.id)).toEqual(['alpha.record', 'beta.record']);
  });

  it('invokes the module handler through the registry definition', async () => {
    const seen: string[] = [];
    const draft = defineModule({
      id: 'fixture',
      events: [pinged],
      eventHandlers: [
        defineHandler({
          id: 'recordPing',
          event: pinged,
          mode: 'sync',
          handle: async (event) => {
            seen.push(event.type);
          },
        }),
      ],
    });
    const [definition] = buildRegistry([draft]).syncHandlersFor('fixture.pinged');
    await definition?.handle(
      {
        eventId: 'e1',
        ownerId: 'o1' as OwnerId,
        type: 'fixture.pinged',
        schemaVersion: 1,
        aggregateId: 'a1',
        aggregateRevision: 1,
        occurredAt: '2026-11-11T00:00:00.000Z',
        payload: {},
      },
      {} as WriteTx,
    );
    expect(seen).toEqual(['fixture.pinged']);
  });

  it('reports registry failures as RegistryError', () => {
    expect(() => buildRegistry([defineModule({ id: 'Bad' })])).toThrow(RegistryError);
  });

  it('freezes the registry', () => {
    const registry = buildRegistry([defineModule({ id: 'kb' })]);
    expect(Object.isFrozen(registry)).toBe(true);
    expect(Object.isFrozen(registry.moduleIds)).toBe(true);
  });
});

describe('resurfacing and context contributions', () => {
  const due = defineResurfacingStrategy({ id: 'fixture.due', sections: ['fixture.due'], collect: async () => [] });
  const dueSection = { id: 'fixture.due', label: 'Jatuh tempo', icon: 'cube', order: 15 };
  const near = defineContextSource({ id: 'fixture.near', related: async () => [] });
  const refused = (code: string) => expect.objectContaining({ code });

  it('lists strategies, sections and context sources of every module in registration order', () => {
    const registry = buildRegistry([
      defineModule({ id: 'fixture', resurfacingStrategies: [due], briefingSections: [dueSection], contextSources: [near] }),
      defineModule({
        id: 'other',
        resurfacingStrategies: [{ ...due, id: 'other.late', sections: ['other.late'] }],
        briefingSections: [{ ...dueSection, id: 'other.late' }],
        contextSources: [{ ...near, id: 'other.near' }],
      }),
      defineModule({ id: 'quiet' }),
    ]);
    expect(registry.resurfacingStrategies.map((s) => s.id)).toEqual(['fixture.due', 'other.late']);
    expect(registry.briefingSections.map((s) => s.id)).toEqual(['fixture.due', 'other.late']);
    expect(registry.contextSources.map((s) => s.id)).toEqual(['fixture.near', 'other.near']);
    expect(Object.isFrozen(registry.resurfacingStrategies)).toBe(true);
    expect(Object.isFrozen(registry.briefingSections)).toBe(true);
    expect(Object.isFrozen(registry.contextSources)).toBe(true);
  });

  it('a module without contributions yields empty lists', () => {
    const registry = buildRegistry([defineModule({ id: 'fixture' })]);
    expect(registry.resurfacingStrategies).toEqual([]);
    expect(registry.briefingSections).toEqual([]);
    expect(registry.contextSources).toEqual([]);
  });

  it('rejects a strategy, section or context source id outside the module namespace', () => {
    for (const draft of [
      { id: 'fixture', resurfacingStrategies: [{ ...due, id: 'other.due' }], briefingSections: [dueSection] },
      { id: 'fixture', briefingSections: [{ ...dueSection, id: 'due' }] },
      { id: 'fixture', briefingSections: [{ ...dueSection, id: 'fixturex.due' }] },
      { id: 'fixture', contextSources: [{ ...near, id: 'platform.near' }] },
      { id: 'fixture', contextSources: [{ ...near, id: 'fixture.near-by' }] },
    ]) {
      expect(() => buildRegistry([defineModule(draft)])).toThrow(refused('invalid_contribution_id'));
    }
  });

  it('rejects the same contribution id registered twice', () => {
    for (const draft of [
      { id: 'fixture', briefingSections: [dueSection, dueSection] },
      { id: 'fixture', briefingSections: [dueSection], resurfacingStrategies: [due, due] },
      { id: 'fixture', contextSources: [near, near] },
    ]) {
      expect(() => buildRegistry([defineModule(draft)])).toThrow(refused('duplicate_contribution_id'));
    }
  });

  it('rejects a strategy that fills a section its module did not register', () => {
    expect(() => buildRegistry([defineModule({ id: 'fixture', resurfacingStrategies: [due] })])).toThrow(
      refused('unknown_section'),
    );
    expect(() =>
      buildRegistry([
        defineModule({ id: 'other', briefingSections: [{ ...dueSection, id: 'other.due' }] }),
        defineModule({
          id: 'fixture',
          briefingSections: [dueSection],
          resurfacingStrategies: [{ ...due, sections: ['fixture.due', 'other.due'] }],
        }),
      ]),
    ).toThrow(refused('unknown_section'));
  });

  it('rejects a strategy without sections', () => {
    expect(() =>
      buildRegistry([
        defineModule({ id: 'fixture', briefingSections: [dueSection], resurfacingStrategies: [{ ...due, sections: [] }] }),
      ]),
    ).toThrow(refused('unknown_section'));
  });

  it.each([-1, 1001, 1.5, Number.NaN])('rejects section order %s', (order) => {
    expect(() => buildRegistry([defineModule({ id: 'fixture', briefingSections: [{ ...dueSection, order }] })])).toThrow(
      refused('invalid_section_order'),
    );
  });

  it('accepts section orders at the boundaries', () => {
    const sections = [
      { ...dueSection, id: 'fixture.first', order: 0 },
      { ...dueSection, id: 'fixture.last', order: 1000 },
    ];
    expect(buildRegistry([defineModule({ id: 'fixture', briefingSections: sections })]).briefingSections).toEqual(sections);
  });
});

describe('search providers and platform handlers', () => {
  const platformPinged = eventOf('platform.pinged');
  const unknownEvent = eventOf('platform.unknown');
  const provider: SearchProvider = { toSearchDocument: async () => null, toChunkSource: async () => null };
  const alphaWithSearch = defineModule({
    id: 'alpha',
    entityKinds: {
      page: { label: 'P', icon: 'x', treeable: true, search: provider },
      file: { label: 'F', icon: 'x', treeable: false },
    },
  });

  it('searchableKinds lists kinds that carry a provider', () => {
    const registry = buildRegistry([alphaWithSearch]);
    expect(registry.searchableKinds).toEqual(['alpha.page']);
    expect(registry.searchProviderFor('alpha.page')).toBe(provider);
    expect(registry.searchProviderFor('alpha.file')).toBeUndefined();
    expect(Object.isFrozen(registry.searchableKinds)).toBe(true);
  });

  it('registers platform handlers under the platform namespace with the kind lookup', () => {
    const seen: string[][] = [];
    const registry = buildRegistry([alphaWithSearch], [platformPinged], (kinds) => {
      seen.push([...kinds.searchableKinds]);
      return [defineHandler({ id: 'indexOnPing', event: platformPinged, mode: 'sync', handle: async () => undefined })];
    });
    expect(seen).toEqual([['alpha.page']]);
    expect(registry.handler('platform.indexOnPing')).toMatchObject({ moduleId: 'platform', mode: 'sync' });
    expect(registry.syncHandlersFor(platformPinged.type).map((h) => h.id)).toContain('platform.indexOnPing');
  });

  it('runs platform handlers before module handlers of the same event', () => {
    const moduleHandler = defineHandler({ id: 'onPing', event: platformPinged, mode: 'sync', handle: async () => undefined });
    const registry = buildRegistry([defineModule({ id: 'alpha', eventHandlers: [moduleHandler] })], [platformPinged], () => [
      defineHandler({ id: 'indexOnPing', event: platformPinged, mode: 'sync', handle: async () => undefined }),
    ]);
    expect(registry.syncHandlersFor(platformPinged.type).map((h) => h.id)).toEqual(['platform.indexOnPing', 'alpha.onPing']);
  });

  it('rejects a platform handler for an unregistered event', () => {
    expect(() =>
      buildRegistry([], [], () => [defineHandler({ id: 'x', event: unknownEvent, mode: 'sync', handle: async () => undefined })]),
    ).toThrow(expect.objectContaining({ code: 'unknown_event' }));
  });

  it('rejects a platform handler with an invalid local name or a duplicate id', () => {
    expect(() =>
      buildRegistry([], [platformPinged], () => [handler('Bad-Name', 'sync', platformPinged)]),
    ).toThrow(expect.objectContaining({ code: 'invalid_local_name' }));
    expect(() =>
      buildRegistry([], [platformPinged], () => [handler('dup', 'sync', platformPinged), handler('dup', 'async', platformPinged)]),
    ).toThrow(expect.objectContaining({ code: 'duplicate_handler_id' }));
  });
});

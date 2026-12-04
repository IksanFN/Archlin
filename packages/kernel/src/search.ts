import type { EventHandlerDraft, ModuleRegistry } from './module';
import type { ReadTx } from './uow';

export interface SearchDocument {
  readonly title: string;
  readonly aliases: readonly string[];
  readonly contextText: string;
  readonly bodyText: string;
  readonly summary: string | null;
  readonly noteTypeId: string | null;
}

export interface ChunkSection {
  readonly headingPath: string;
  readonly text: string;
}

export interface ChunkSource {
  readonly title: string;
  readonly contextText: string;
  readonly sections: readonly ChunkSection[];
}

export interface SearchProvider {
  // null only when the entity or its module row does not exist; trashed entities still return a document.
  toSearchDocument(entityId: string, tx: ReadTx): Promise<SearchDocument | null>;
  toChunkSource(entityId: string, tx: ReadTx): Promise<ChunkSource | null>;
}

export type KindLookup = Pick<ModuleRegistry, 'entityKind' | 'treeableKinds' | 'searchableKinds' | 'searchProviderFor'>;

// Called once, after every module kind is known, so platform handlers can act on the kinds that opted in.
export type PlatformHandlerFactory = (kinds: KindLookup) => readonly EventHandlerDraft<unknown>[];

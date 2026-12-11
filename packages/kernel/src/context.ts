import type { SurfaceEntity } from './resurfacing';
import type { ReadTx } from './uow';

export interface ContextSubject {
  // Null for captured text, which is not an entity yet and sits in no space.
  readonly entity: SurfaceEntity | null;
  readonly title: string;
  readonly text: string;
  readonly tagIds: readonly string[];
  readonly spaceId: string | null;
}

export type RelatedSeverity = 'info' | 'warning';

export interface RelatedItem {
  readonly entityId: string;
  readonly reason: string;
  readonly score: number;
  readonly severity: RelatedSeverity;
  readonly message?: string;
}

export interface ContextSource {
  readonly id: string;
  related(subject: ContextSubject, tx: ReadTx): Promise<RelatedItem[]>;
}

export function defineContextSource(source: ContextSource): ContextSource {
  return source;
}

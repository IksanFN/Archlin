// Checked by `pnpm typecheck`, never executed. An unused @ts-expect-error makes tsc fail, so each
// line below proves that the contract rejects the misuse it describes.
import type { ContextSubject } from './context';
import type { EventDefinition, EventPublisher } from './events';
import type { ResurfaceContext, ResurfacingStrategy, SurfaceItem } from './resurfacing';
import type { OwnerId, OwnerUnitOfWork, ReadTx, WriteTx } from './uow';

declare const uow: OwnerUnitOfWork;
declare const publisher: EventPublisher;
declare const readTx: ReadTx;
declare const pinged: EventDefinition<{ n: number }>;

// @ts-expect-error a plain object is not an OwnerScope
void uow.read({ ownerId: 'x' as OwnerId }, async () => 1);
// @ts-expect-error publishing requires a write transaction
void publisher.publish({ definition: pinged, aggregateId: 'a', aggregateRevision: 1, payload: { n: 1 } }, readTx);
// @ts-expect-error payload must match the event definition
void publisher.publish({ definition: pinged, aggregateId: 'a', aggregateRevision: 1, payload: { n: 'x' } }, {} as WriteTx);

// An aggregate item stands for no single entity, and captured text has neither an entity nor a space.
const aggregate: SurfaceItem = {
  key: 'inbox:2026-12-11',
  strategyId: 'platform.inboxAging',
  section: 'platform.inbox',
  reason: 'r',
  priority: 0,
  actions: [],
  notify: 'digest',
  count: 3,
};
const captured: ContextSubject = { entity: null, title: '', text: 't', tagIds: [], spaceId: null };
void captured;

declare const strategy: ResurfacingStrategy;
declare const resurfaceContext: ResurfaceContext;
// @ts-expect-error an action writes, so it needs a write transaction
void strategy.act?.(aggregate, 'done', resurfaceContext, readTx);

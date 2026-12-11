import { SURFACE_ACTION_ID_PATTERN, SURFACE_KEY_PATTERN, ValidationError } from '@archlin/kernel';
import type { OwnerScope, OwnerUnitOfWork, ResurfaceContext, ResurfacingStrategy, SurfaceItem } from '@archlin/kernel';
import { beforeAll, describe, expect, it } from 'vitest';

export interface ResurfacingStrategyHarness {
  uow: OwnerUnitOfWork;
  scope: OwnerScope;
  strategy: ResurfacingStrategy;
  registeredSections: readonly string[];
  context(): Promise<ResurfaceContext>;
  // Leaves exactly one thing due. A null entity marks an aggregate strategy, such as the Inbox.
  seedDue(): Promise<{ entityId: string | null }>;
  trash(entityId: string): Promise<void>;
}

// Behaviour every strategy must share, so the briefing can merge, act and send without knowing it (spec 16.5).
export function resurfacingStrategyContract(name: string, setup: () => Promise<ResurfacingStrategyHarness>): void {
  describe(`ResurfacingStrategy contract: ${name}`, () => {
    let harness: ResurfacingStrategyHarness;

    beforeAll(async () => {
      harness = await setup();
    });

    const collect = async (): Promise<SurfaceItem[]> => {
      const ctx = await harness.context();
      return harness.uow.read(harness.scope, (tx) => harness.strategy.collect(ctx, tx));
    };

    const collectDue = async (): Promise<{ entityId: string | null; items: SurfaceItem[] }> => {
      const { entityId } = await harness.seedDue();
      const items = await collect();
      expect(items.length).toBeGreaterThan(0);
      return { entityId, items };
    };

    it('keys are stable for the same input', async () => {
      const { items } = await collectDue();
      expect((await collect()).map((item) => item.key)).toEqual(items.map((item) => item.key));
    });

    it('every key and action id matches the kernel patterns', async () => {
      const { items } = await collectDue();
      for (const item of items) {
        expect(item.strategyId).toBe(harness.strategy.id);
        expect(item.key).toMatch(SURFACE_KEY_PATTERN);
        for (const action of item.actions) expect(action.id).toMatch(SURFACE_ACTION_ID_PATTERN);
      }
    });

    it('every item uses a section the strategy declares and that is registered', async () => {
      const { items } = await collectDue();
      for (const item of items) {
        expect(harness.strategy.sections).toContain(item.section);
        expect(harness.registeredSections).toContain(item.section);
      }
    });

    it('never returns an entity in the Trash', async () => {
      const { entityId, items } = await collectDue();
      if (entityId === null) return;
      expect(items.map((item) => item.entity?.id)).toContain(entityId);
      await harness.trash(entityId);
      expect((await collect()).map((item) => item.entity?.id)).not.toContain(entityId);
    });

    it('refuses an unknown action with ValidationError and changes nothing', async () => {
      const { items } = await collectDue();
      const item = items[0];
      const act = harness.strategy.act?.bind(harness.strategy);
      if (!act || !item) return;
      const ctx = await harness.context();
      await expect(harness.uow.write(harness.scope, (tx) => act(item, 'notAnAction', ctx, tx))).rejects.toBeInstanceOf(
        ValidationError,
      );
      expect(await collect()).toEqual(items);
    });
  });
}

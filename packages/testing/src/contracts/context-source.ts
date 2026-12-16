import type { ContextSource, ContextSubject, OwnerScope, OwnerUnitOfWork, RelatedItem } from '@archlin/kernel';
import { beforeAll, describe, expect, it } from 'vitest';

export interface ContextSourceHarness {
  uow: OwnerUnitOfWork;
  scope: OwnerScope;
  source: ContextSource;
  // A subject with at least one related entity for this source, and that entity's id. Where the source can, the
  // subject should also qualify itself, so that leaving it out is really tested.
  seedRelated(): Promise<{ subject: ContextSubject; relatedId: string }>;
  trash(entityId: string): Promise<void>;
}

// Behaviour every source must share, so the panel can merge them without knowing any of them (spec 16.5).
export function contextSourceContract(name: string, setup: () => Promise<ContextSourceHarness>): void {
  describe(`ContextSource contract: ${name}`, () => {
    let harness: ContextSourceHarness;

    beforeAll(async () => {
      harness = await setup();
    });

    const related = (subject: ContextSubject): Promise<RelatedItem[]> =>
      harness.uow.read(harness.scope, (tx) => harness.source.related(subject, tx));

    const seeded = async () => {
      const seed = await harness.seedRelated();
      const items = await related(seed.subject);
      expect(items.map((item) => item.entityId)).toContain(seed.relatedId);
      return { ...seed, items };
    };

    it('never returns the subject entity', async () => {
      const { subject, items } = await seeded();
      expect(items.map((item) => item.entityId)).not.toContain(subject.entity?.id);
    });

    it('never returns an entity in the Trash', async () => {
      const { subject, relatedId } = await seeded();
      await harness.trash(relatedId);
      expect((await related(subject)).map((item) => item.entityId)).not.toContain(relatedId);
    });

    it('answers a text-only subject without throwing', async () => {
      const { subject } = await seeded();
      const textOnly: ContextSubject = { entity: null, title: '', text: subject.text, tagIds: [], spaceId: null };
      await expect(related(textOnly)).resolves.toBeInstanceOf(Array);
    });

    it('scores are finite and severities are info or warning', async () => {
      const { items } = await seeded();
      for (const item of items) {
        expect(Number.isFinite(item.score)).toBe(true);
        expect(['info', 'warning']).toContain(item.severity);
        expect(item.reason).not.toBe('');
      }
    });
  });
}

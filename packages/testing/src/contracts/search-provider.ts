import type { OwnerScope, OwnerUnitOfWork, SearchProvider } from '@archlin/kernel';
import { beforeAll, describe, expect, it } from 'vitest';

export interface SearchProviderHarness {
  uow: OwnerUnitOfWork;
  scope: OwnerScope;
  provider: SearchProvider;
  createEntity(title: string): Promise<string>;
  trashEntity(id: string): Promise<void>;
}

// Behaviour every kind's search provider must share, so the indexer can rely on it without knowing the kind.
export function searchProviderContract(name: string, setup: () => Promise<SearchProviderHarness>): void {
  describe(`SearchProvider contract: ${name}`, () => {
    let harness: SearchProviderHarness;

    beforeAll(async () => {
      harness = await setup();
    });

    it('returns null from both methods for an unknown entity', async () => {
      const { uow, scope, provider } = harness;
      const unknownId = crypto.randomUUID();
      await uow.read(scope, async (tx) => {
        expect(await provider.toSearchDocument(unknownId, tx)).toBeNull();
        expect(await provider.toChunkSource(unknownId, tx)).toBeNull();
      });
    });

    it('builds a document titled like the entity, with a stable chunk source', async () => {
      const { uow, scope, provider, createEntity } = harness;
      const id = await createEntity('Judul kontrak');
      await uow.read(scope, async (tx) => {
        const document = await provider.toSearchDocument(id, tx);
        expect(document?.title).toBe('Judul kontrak');
        const source = await provider.toChunkSource(id, tx);
        expect(source).not.toBeNull();
        expect(await provider.toChunkSource(id, tx)).toEqual(source);
        expect(await provider.toSearchDocument(id, tx)).toEqual(document);
      });
    });

    it('still returns a document for an entity in the Trash', async () => {
      const { uow, scope, provider, createEntity, trashEntity } = harness;
      const id = await createEntity('Dokumen terhapus');
      await trashEntity(id);
      await uow.read(scope, async (tx) => {
        expect((await provider.toSearchDocument(id, tx))?.title).toBe('Dokumen terhapus');
      });
    });
  });
}

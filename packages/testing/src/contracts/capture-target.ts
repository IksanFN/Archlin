import { sqlFor } from '@archlin/db/scoped';
import type { CaptureItem, CaptureTarget, OwnerScope, OwnerUnitOfWork } from '@archlin/kernel';
import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';

export interface CaptureTargetHarness {
  uow: OwnerUnitOfWork;
  scope: OwnerScope;
  target: CaptureTarget;
  // An item the target can commit, with one file when the target supports files.
  item(): Promise<CaptureItem>;
  validInput(): Promise<unknown>;
  invalidInput: unknown;
  // Rows the target writes, counted outside any transaction.
  writes(): Promise<number>;
}

// Behaviour every capture target must share, so triage can stay atomic without knowing the module (spec 16.5).
export function captureTargetContract(name: string, setup: () => Promise<CaptureTargetHarness>): void {
  describe(`CaptureTarget contract: ${name}`, () => {
    let harness: CaptureTargetHarness;

    beforeAll(async () => {
      harness = await setup();
    });

    it('refuses invalid input before writing anything', async () => {
      const before = await harness.writes();
      expect(() => harness.target.inputSchema.parse(harness.invalidInput)).toThrow();
      expect(await harness.writes()).toBe(before);
    });

    it('commits an entity that exists and is not in the Trash', async () => {
      const { uow, scope, target } = harness;
      const item = await harness.item();
      const input = target.inputSchema.parse(await harness.validInput());
      const before = await harness.writes();
      const { entityId } = await uow.write(scope, (tx) => target.commit(item, input, tx));
      const entity = await uow.read(scope, async (tx) => {
        const { rows } = await sql<{ deleted_at: Date | null }>`
          select deleted_at from public.entities where id = ${entityId}`.execute(sqlFor(tx));
        return rows[0];
      });
      expect(entity).toEqual({ deleted_at: null });
      expect(await harness.writes()).toBeGreaterThan(before);
    });

    it('leaves nothing behind when the caller transaction rolls back', async () => {
      const { uow, scope, target } = harness;
      const item = await harness.item();
      const input = target.inputSchema.parse(await harness.validInput());
      const before = await harness.writes();
      await expect(
        uow.write(scope, async (tx) => {
          await target.commit(item, input, tx);
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');
      expect(await harness.writes()).toBe(before);
    });
  });
}

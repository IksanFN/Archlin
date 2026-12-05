import { describe, expect, it } from 'vitest';
import { buildCaptureTargets, CAPTURE_TARGET_ID_PATTERN, defineCaptureTarget } from './capture';
import type { CaptureTarget } from './capture';

const target = (id: string): CaptureTarget =>
  defineCaptureTarget({
    id,
    label: 'x',
    icon: 'x',
    inputSchema: { parse: (v: unknown) => v },
    commit: async () => ({ entityId: 'e' }),
  });

// Clients validate a triage request with the exported pattern, so it must accept exactly what registration accepts.
describe('CAPTURE_TARGET_ID_PATTERN', () => {
  it.each(['kb.newPage', 'fixture.note', 'kb.NewPage', 'kb.new-page', 'k.newPage', 'kb.', 'newPage', 'kb.new.page', `kb.${'a'.repeat(49)}`])(
    'agrees with registration on %j',
    (id) => {
      const prefix = id.split('.')[0] ?? '';
      const registers = (() => {
        try {
          buildCaptureTargets([prefix], [target(id)]);
          return true;
        } catch {
          return false;
        }
      })();
      expect(CAPTURE_TARGET_ID_PATTERN.test(id)).toBe(registers);
    },
  );
});

describe('buildCaptureTargets', () => {
  it('looks targets up by full id in registration order', () => {
    const registry = buildCaptureTargets(['kb', 'fixture'], [target('kb.newPage'), target('fixture.note')]);
    expect(registry.ids).toEqual(['kb.newPage', 'fixture.note']);
    expect(registry.get('fixture.note')?.id).toBe('fixture.note');
    expect(registry.get('kb.unknown')).toBeUndefined();
    expect(Object.isFrozen(registry)).toBe(true);
    expect(Object.isFrozen(registry.ids)).toBe(true);
  });

  it.each(['other.newPage', 'kbx.newPage', 'kb.NewPage', 'kb.', 'kb.new-page', 'newPage', 'kb.new.page'])(
    'rejects target id %j',
    (id) => {
      expect(() => buildCaptureTargets(['kb'], [target(id)])).toThrow(expect.objectContaining({ code: 'invalid_capture_target' }));
    },
  );

  it('rejects a duplicate target id', () => {
    expect(() => buildCaptureTargets(['kb'], [target('kb.newPage'), target('kb.newPage')])).toThrow(
      expect.objectContaining({ code: 'duplicate_capture_target' }),
    );
  });

  it('a target for a concrete input fits the registry type', () => {
    const typed = defineCaptureTarget<{ entityId: string }>({
      id: 'kb.appendToPage',
      label: 'x',
      icon: 'x',
      inputSchema: { parse: (v: unknown) => v as { entityId: string } },
      commit: async (_item, input) => ({ entityId: input.entityId }),
    });
    expect(buildCaptureTargets(['kb'], [typed]).ids).toEqual(['kb.appendToPage']);
  });
});

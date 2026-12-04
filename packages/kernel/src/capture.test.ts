import { describe, expect, it } from 'vitest';
import { buildCaptureTargets, defineCaptureTarget } from './capture';
import type { CaptureTarget } from './capture';

const target = (id: string): CaptureTarget =>
  defineCaptureTarget({
    id,
    label: 'x',
    icon: 'x',
    inputSchema: { parse: (v: unknown) => v },
    commit: async () => ({ entityId: 'e' }),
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

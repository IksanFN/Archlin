import { describe, expect, it } from 'vitest';
import { isQuickNoteShortcut, quickNoteShortcutLabel } from './quick-note-shortcut';

const key = (over: Partial<KeyboardEvent>) => ({
  code: 'KeyN',
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  getModifierState: () => false,
  ...over,
});

describe('quick note shortcut', () => {
  it('opens on Ctrl or Cmd with Alt and N, matched by physical key', () => {
    expect(isQuickNoteShortcut(key({ ctrlKey: true, altKey: true }))).toBe(true);
    expect(isQuickNoteShortcut(key({ metaKey: true, altKey: true }))).toBe(true);
  });

  it('still accepts the spec combination where the browser passes it on', () => {
    expect(isQuickNoteShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isQuickNoteShortcut(key({ metaKey: true, shiftKey: true }))).toBe(true);
  });

  it('ignores plain N, Alt+N alone, another key and composition', () => {
    expect(isQuickNoteShortcut(key({}))).toBe(false);
    expect(isQuickNoteShortcut(key({ altKey: true }))).toBe(false);
    expect(isQuickNoteShortcut(key({ ctrlKey: true }))).toBe(false);
    expect(isQuickNoteShortcut(key({ ctrlKey: true, altKey: true, code: 'KeyM' }))).toBe(false);
    expect(isQuickNoteShortcut(key({ ctrlKey: true, altKey: true, isComposing: true }))).toBe(false);
  });

  // AltGr reports Ctrl+Alt on Windows and types a character on several layouts, so Shift must not join the shown chord.
  it('ignores the shown chord with Shift added', () => {
    expect(isQuickNoteShortcut(key({ ctrlKey: true, altKey: true, shiftKey: true }))).toBe(false);
  });

  it('ignores AltGr, which Windows reports as Ctrl+Alt while it types a letter such as the Polish ń', () => {
    expect(isQuickNoteShortcut(key({ ctrlKey: true, altKey: true, getModifierState: (name) => name === 'AltGraph' }))).toBe(false);
  });

  it('labels the shortcut per platform', () => {
    expect(quickNoteShortcutLabel('Win32')).toBe('Ctrl Alt N');
    expect(quickNoteShortcutLabel('Linux x86_64')).toBe('Ctrl Alt N');
    expect(quickNoteShortcutLabel('MacIntel')).toBe('⌘⌥N');
    expect(quickNoteShortcutLabel('macOS')).toBe('⌘⌥N');
  });
});

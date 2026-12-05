import { messages } from '../i18n/id';
import { isMacPlatform } from './platform';

type ShortcutKeys = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'getModifierState'>;

// Ctrl/Cmd+Alt+N is the shown chord; the spec's Ctrl/Cmd+Shift+N opens Incognito in Chrome but passes elsewhere.
// Matched by physical key, because Alt changes the produced character on macOS.
export function isQuickNoteShortcut(event: ShortcutKeys): boolean {
  // Windows reports AltGr as Ctrl+Alt, and on several layouts AltGr+N types a letter.
  if (event.isComposing || event.code !== 'KeyN' || event.getModifierState('AltGraph')) return false;
  return (event.ctrlKey || event.metaKey) && event.altKey !== event.shiftKey;
}

export function quickNoteShortcutLabel(platform: string): string {
  const copy = messages.capture.quickNote;
  return isMacPlatform(platform) ? copy.shortcutMac : copy.shortcutWindows;
}

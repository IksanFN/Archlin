import { EXPLICIT_TRIGGER_SOURCE_ID } from '@archlin/platform/contracts';
import { describe, expect, it } from 'vitest';
import {
  RELATED_PANEL_STORAGE_KEY,
  readRelatedOpen,
  relatedPanelMode,
  rulesUnchecked,
  writeRelatedOpen,
} from './related-panel-state';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

const refusing: Storage = {
  length: 0,
  clear: () => undefined,
  getItem: () => {
    throw new Error('blocked');
  },
  key: () => null,
  removeItem: () => undefined,
  setItem: () => {
    throw new Error('blocked');
  },
};

describe('relatedPanelMode', () => {
  it('docks from 1280, uses a right sheet from 768 and a bottom sheet below', () => {
    expect(relatedPanelMode(1440)).toBe('docked');
    expect(relatedPanelMode(1280)).toBe('docked');
    expect(relatedPanelMode(1279)).toBe('sheet-right');
    expect(relatedPanelMode(768)).toBe('sheet-right');
    expect(relatedPanelMode(767)).toBe('sheet-bottom');
  });
});

describe('remembered choice', () => {
  it('opens by default only when docked and remembers the choice', () => {
    const storage = memoryStorage();
    expect(readRelatedOpen(storage, 'docked')).toBe(true);
    expect(readRelatedOpen(storage, 'sheet-right')).toBe(false);

    writeRelatedOpen(storage, false);
    expect(readRelatedOpen(storage, 'docked')).toBe(false);
    expect(storage.getItem(RELATED_PANEL_STORAGE_KEY)).toBe('0');

    writeRelatedOpen(storage, true);
    expect(readRelatedOpen(storage, 'docked')).toBe(true);
  });

  it('never opens a sheet by itself, whatever was remembered on a wide screen', () => {
    const storage = memoryStorage();
    writeRelatedOpen(storage, true);

    expect(readRelatedOpen(storage, 'sheet-bottom')).toBe(false);
  });

  it('keeps the default when the browser refuses storage', () => {
    expect(readRelatedOpen(refusing, 'docked')).toBe(true);
    expect(() => writeRelatedOpen(refusing, false)).not.toThrow();
    expect(readRelatedOpen(null, 'docked')).toBe(true);
  });
});

describe('rulesUnchecked', () => {
  const ready = (degraded: string[]) => ({ status: 'ready' as const, data: { warnings: [], related: [], degraded } });

  it('says the rules could not be checked when the source that raises them did not answer', () => {
    expect(rulesUnchecked({ status: 'error' })).toBe(true);
    expect(rulesUnchecked(ready([EXPLICIT_TRIGGER_SOURCE_ID]))).toBe(true);
    expect(rulesUnchecked(ready(['platform.similar']))).toBe(false);
    expect(rulesUnchecked({ status: 'loading' })).toBe(false);
  });
});

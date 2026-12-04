export const SPOTLIGHT_DEBOUNCE_MS = 150;
export const SPOTLIGHT_LOADING_DELAY_MS = 300;
export const SPOTLIGHT_LIMIT = 8;

export interface SearchSession<T> {
  next(): number;
  accept(seq: number, value: T): boolean;
  latest(): number;
}

// accept takes the value only to bind the session to its answer type; ordering depends on seq alone.
export function createSearchSession<T>(): SearchSession<T> {
  let newest = 0;
  return {
    next: () => ++newest,
    accept: (seq) => seq === newest && seq > 0,
    latest: () => newest,
  };
}

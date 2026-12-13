// The sidebar count and the screens that change what is due share no store; a change pings the listeners.
const listeners = new Set<() => void>();

export function subscribeBriefingChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyBriefingChanged(): void {
  for (const listener of listeners) listener();
}

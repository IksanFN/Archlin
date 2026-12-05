// The sidebar badge and the screens that change the Inbox share no store; a change pings the listeners.
const listeners = new Set<() => void>();

export function subscribeInboxChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyInboxChanged(): void {
  for (const listener of listeners) listener();
}

import { CAPTURE_DB_NAME, CAPTURE_DB_VERSION } from './capture-queue';
import type { CaptureStore, MetaKey, QueuedCapture } from './capture-queue';

const QUEUE_STORE = 'queue';
const META_STORE = 'meta';

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(CAPTURE_DB_NAME, CAPTURE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(QUEUE_STORE)) db.createObjectStore(QUEUE_STORE, { keyPath: 'clientCaptureId' });
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open capture store'));
  });
}

async function runTx<T>(
  factory: IDBFactory,
  storeName: typeof QUEUE_STORE | typeof META_STORE,
  mode: IDBTransactionMode,
  execute: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase(factory);
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = execute(tx.objectStore(storeName));
    tx.oncomplete = () => {
      db.close();
      resolve(request.result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? request.error ?? new Error('Capture store transaction failed'));
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? new Error('Capture store transaction aborted'));
    };
  });
}

export function openCaptureStore(factory?: IDBFactory): CaptureStore {
  const idb = (): IDBFactory => {
    const resolved = factory ?? globalThis.indexedDB;
    if (resolved === undefined) throw new Error('IndexedDB is unavailable');
    return resolved;
  };

  return {
    async put(record: QueuedCapture): Promise<void> {
      await runTx(idb(), QUEUE_STORE, 'readwrite', (store) => store.put(record));
    },

    async get(clientCaptureId: string): Promise<QueuedCapture | undefined> {
      const result = await runTx(idb(), QUEUE_STORE, 'readonly', (store) => store.get(clientCaptureId) as IDBRequest<QueuedCapture | undefined>);
      return result;
    },

    async all(): Promise<QueuedCapture[]> {
      const rows = await runTx(idb(), QUEUE_STORE, 'readonly', (store) => store.getAll() as IDBRequest<QueuedCapture[]>);
      return rows.sort((a, b) => a.createdAt - b.createdAt || a.clientCaptureId.localeCompare(b.clientCaptureId));
    },

    async delete(clientCaptureId: string): Promise<void> {
      await runTx(idb(), QUEUE_STORE, 'readwrite', (store) => store.delete(clientCaptureId));
    },

    async clear(): Promise<void> {
      await runTx(idb(), QUEUE_STORE, 'readwrite', (store) => store.clear());
    },

    async getMeta(key: MetaKey): Promise<string | null> {
      const value = await runTx(idb(), META_STORE, 'readonly', (store) => store.get(key) as IDBRequest<unknown>);
      return typeof value === 'string' ? value : null;
    },

    async setMeta(key: MetaKey, value: string | null): Promise<void> {
      if (value === null) {
        await runTx(idb(), META_STORE, 'readwrite', (store) => store.delete(key));
      } else {
        await runTx(idb(), META_STORE, 'readwrite', (store) => store.put(value, key));
      }
    },
  };
}

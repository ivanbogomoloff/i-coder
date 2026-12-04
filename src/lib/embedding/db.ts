import { EMBEDDING_STORE, openDb } from '../fs/idb';
import type { IndexChunk } from './blob';

export type StoredChunk = IndexChunk & {
  key: string;
  projectKey: string;
  dimensions: number;
};

function chunkKey(projectKey: string, id: string): string {
  return `${projectKey}\0${id}`;
}

export async function listProjectChunks(projectKey: string): Promise<StoredChunk[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(EMBEDDING_STORE, 'readonly');
    const index = tx.objectStore(EMBEDDING_STORE).index('byProject');
    const req = index.getAll(projectKey);
    req.onsuccess = () => resolve((req.result as StoredChunk[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

export async function replaceProjectChunks(projectKey: string, chunks: IndexChunk[], dimensions: number): Promise<void> {
  const existing = await listProjectChunks(projectKey);
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(EMBEDDING_STORE, 'readwrite');
    const store = tx.objectStore(EMBEDDING_STORE);
    for (const row of existing) store.delete(row.key);
    for (const chunk of chunks) {
      const row: StoredChunk = {
        ...chunk,
        vector: chunk.vector,
        key: chunkKey(projectKey, chunk.id),
        projectKey,
        dimensions,
      };
      store.put(row);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function upsertProjectChunks(projectKey: string, chunks: IndexChunk[], dimensions: number): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(EMBEDDING_STORE, 'readwrite');
    const store = tx.objectStore(EMBEDDING_STORE);
    for (const chunk of chunks) {
      store.put({
        ...chunk,
        vector: chunk.vector,
        key: chunkKey(projectKey, chunk.id),
        projectKey,
        dimensions,
      } satisfies StoredChunk);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteProjectChunkIds(projectKey: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(EMBEDDING_STORE, 'readwrite');
    const store = tx.objectStore(EMBEDDING_STORE);
    for (const id of ids) store.delete(chunkKey(projectKey, id));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

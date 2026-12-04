import {
  openDb,
  CLOUD_FILES_STORE,
  CLOUD_META_STORE,
} from './idb';

export type CloudFileEntry = {
  path: string;
  kind: 'file' | 'directory';
  content?: string;
  /** Raw bytes that must survive a round-trip (`.git` objects, media, other binaries). */
  bytes?: Uint8Array;
  /** Last write time of a file in ms. Missing for rows written before this field existed. */
  mtimeMs?: number;
};

export type CloudProjectMeta = {
  name: string;
  dirty: boolean;
  cloudSyncedAt: string | null;
};

function entryId(projectId: string, path: string): string {
  return `${projectId}\0${path}`;
}

export async function getCloudProjectMeta(projectId: string): Promise<CloudProjectMeta | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CLOUD_META_STORE, 'readonly');
    const req = tx.objectStore(CLOUD_META_STORE).get(projectId);
    req.onsuccess = () => {
      const v = req.result as CloudProjectMeta | undefined;
      resolve(v ?? null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function setCloudProjectMeta(projectId: string, meta: CloudProjectMeta): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(CLOUD_META_STORE, 'readwrite');
    tx.objectStore(CLOUD_META_STORE).put(meta, projectId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listCloudProjectEntries(projectId: string): Promise<CloudFileEntry[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CLOUD_FILES_STORE, 'readonly');
    const idx = tx.objectStore(CLOUD_FILES_STORE).index('byProject');
    const req = idx.getAll(projectId);
    req.onsuccess = () => {
      const rows = (req.result ?? []) as {
        path: string;
        kind: 'file' | 'directory';
        content?: string;
        bytes?: Uint8Array;
        mtimeMs?: number;
      }[];
      resolve(
        rows.map((r) => ({ path: r.path, kind: r.kind, content: r.content, bytes: r.bytes, mtimeMs: r.mtimeMs })),
      );
    };
    req.onerror = () => reject(req.error);
  });
}

export async function putCloudProjectEntries(
  projectId: string,
  entries: CloudFileEntry[],
): Promise<void> {
  if (!entries.length) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(CLOUD_FILES_STORE, 'readwrite');
    const store = tx.objectStore(CLOUD_FILES_STORE);
    for (const e of entries) {
      store.put({
        id: entryId(projectId, e.path),
        projectId,
        path: e.path,
        kind: e.kind,
        content: e.kind === 'file' ? e.content : undefined,
        bytes: e.kind === 'file' ? e.bytes : undefined,
        mtimeMs: e.kind === 'file' ? e.mtimeMs : undefined,
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteCloudProjectEntry(projectId: string, path: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(CLOUD_FILES_STORE, 'readwrite');
    tx.objectStore(CLOUD_FILES_STORE).delete(entryId(projectId, path));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearCloudProjectFiles(projectId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([CLOUD_FILES_STORE, CLOUD_META_STORE], 'readwrite');
    const store = tx.objectStore(CLOUD_FILES_STORE);
    const idx = store.index('byProject');
    const req = idx.openKeyCursor(IDBKeyRange.only(projectId));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
    tx.objectStore(CLOUD_META_STORE).delete(projectId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

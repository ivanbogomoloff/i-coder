import { DB_NAME } from '../fs/idb';

/** Who currently owns localStorage / IndexedDB in this browser. */
export const LOCAL_OWNER_KEY = 'ai-context:local-owner';
export const ANONYMOUS_OWNER = 'anonymous';

export type OwnerSync = 'keep' | 'claim' | 'wipe';

/**
 * keep — same owner, leave project data.
 * claim — first anonymous visit, stamp the owner and keep existing local files.
 * wipe — logout, login, or a different user: drop localStorage and IndexedDB.
 */
export function ownerSyncAction(prev: string | null, userId: string | null): OwnerSync {
  const next = userId ?? ANONYMOUS_OWNER;
  if (prev === next) return 'keep';
  if (prev === null && next === ANONYMOUS_OWNER) return 'claim';
  return 'wipe';
}

export function readLocalOwner(): string | null {
  try {
    return localStorage.getItem(LOCAL_OWNER_KEY);
  } catch {
    return null;
  }
}

export function writeLocalOwner(userId: string | null): void {
  try {
    localStorage.setItem(LOCAL_OWNER_KEY, userId ?? ANONYMOUS_OWNER);
  } catch {
    /* private mode */
  }
}

export async function clearBrowserStorage(): Promise<void> {
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
  await deleteIndexedDbs();
}

async function deleteIndexedDbs(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const names = new Set<string>([DB_NAME]);
  if (typeof indexedDB.databases === 'function') {
    try {
      const dbs = await indexedDB.databases();
      for (const db of dbs) {
        if (db.name) names.add(db.name);
      }
    } catch {
      /* databases() is optional */
    }
  }
  await Promise.all(
    [...names].map(
      (name) =>
        new Promise<void>((resolve) => {
          const req = indexedDB.deleteDatabase(name);
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
        }),
    ),
  );
}

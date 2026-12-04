import { loadHandleValue, saveHandleValue } from '../fs/idb';

/** Bump when the stored shape changes; other versions are ignored on load. */
export const SNAPSHOT_VERSION = 1;

/** Above this many content characters the snapshot is not stored and F5 walks the full tree. */
export const MAX_SNAPSHOT_CHARS = 64 * 1024 * 1024;

export type SnapshotFile = {
  path: string;
  /** Disk signature at read time (`size:mtimeMs`), or null when the file system gave no mtime. */
  sig: string | null;
  content: string;
};

type StoredSnapshot = { version: number; files: SnapshotFile[] };

/**
 * Cheap change check for a file: same signature means the cached content is still what is on disk.
 * Returns null when there is no usable mtime, so the caller must read the file.
 */
export function fileSignature(stat: { size: number; mtimeMs: number }): string | null {
  if (!(stat.mtimeMs > 0)) return null;
  return `${stat.size}:${stat.mtimeMs}`;
}

function snapshotKey(projectKey: string): string {
  return `searchSnapshot:${projectKey}`;
}

/** Stored snapshot of the project index, or null when there is none or it cannot be used. */
export async function loadSearchSnapshot(projectKey: string): Promise<SnapshotFile[] | null> {
  const value = (await loadHandleValue(snapshotKey(projectKey))) as StoredSnapshot | null | undefined;
  if (!value || value.version !== SNAPSHOT_VERSION || !Array.isArray(value.files)) return null;
  return value.files;
}

/** Store the snapshot, or clear it when the content is over the size cap. */
export async function saveSearchSnapshot(projectKey: string, files: SnapshotFile[]): Promise<void> {
  let chars = 0;
  for (const file of files) chars += file.content.length;
  const value: StoredSnapshot | null =
    chars > MAX_SNAPSHOT_CHARS ? null : { version: SNAPSHOT_VERSION, files };
  await saveHandleValue(snapshotKey(projectKey), value);
}

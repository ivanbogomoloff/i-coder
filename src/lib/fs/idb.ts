import type { ModelRequestSettings } from '../types';
import { normalizeModelRequest } from '../llm/model-request';
import { isDesktop } from '../platform/detect';
import {
  desktopHandleDelete,
  desktopHandleGet,
  desktopHandleSet,
  localStoreReady,
} from '../platform/local-store';

export const DB_NAME = 'ai-coder';
const STORE = 'handles';
export const CLOUD_FILES_STORE = 'cloudFiles';
export const CLOUD_META_STORE = 'cloudMeta';
const ROOT_KEY = 'workspaceRoot';
const ROOT_PROJECT_ID_KEY = 'workspaceProjectId';
const ROOT_PATH_KEY = 'workspaceRootPath';
const CLOUD_LINK_KEY = 'cloudProjectLink';
const LAST_CLOUD_SESSION_KEY = 'lastCloudSession';
const LAST_MEMORY_SESSION_KEY = 'lastMemorySession';
const RECENT_KEY = 'recentProjects';
export const DB_VERSION = 5;
export const EMBEDDING_STORE = 'embeddingChunks';
export const MAX_RECENT_PROJECTS = 10;
/** A stuck FileSystemHandle.isSameEntry must not hold project open. */
const SAME_ENTRY_TIMEOUT_MS = 1000;

export type RecentLocalRecord = {
  kind: 'local';
  name: string;
  projectId: string;
  handle?: FileSystemDirectoryHandle;
  /** Absolute OS path. Desktop recent projects store this instead of a browser handle. */
  nativePath?: string;
  lastOpened: number;
};

export type RecentCloudRecord = {
  kind: 'cloud';
  name: string;
  projectId: string;
  lastOpened: number;
};

export type RecentProjectRecord = RecentLocalRecord | RecentCloudRecord;

export type CloudLinkRecord = {
  projectId: string;
  name: string;
};

/** Unsaved in-browser project that should reopen after a reload. */
export type MemorySessionRecord = {
  tempId: string;
  name: string;
};

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(CLOUD_FILES_STORE)) {
        const store = db.createObjectStore(CLOUD_FILES_STORE, { keyPath: 'id' });
        store.createIndex('byProject', 'projectId', { unique: false });
      }
      if (!db.objectStoreNames.contains(CLOUD_META_STORE)) {
        db.createObjectStore(CLOUD_META_STORE);
      }
      if (!db.objectStoreNames.contains(EMBEDDING_STORE)) {
        const chunks = db.createObjectStore(EMBEDDING_STORE, { keyPath: 'key' });
        chunks.createIndex('byProject', 'projectKey', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

async function idbHandleGet(key: string): Promise<unknown> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbHandlePut(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbHandleDelete(...keys: string[]): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    for (const key of keys) store.delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function desktopHandlesActive(): boolean {
  return isDesktop() && localStoreReady();
}

async function handlesGet(key: string): Promise<unknown> {
  if (desktopHandlesActive()) return desktopHandleGet(key);
  return idbHandleGet(key);
}

async function handlesPut(key: string, value: unknown): Promise<void> {
  if (desktopHandlesActive()) {
    await desktopHandleSet(key, value);
    return;
  }
  await idbHandlePut(key, value);
}

async function handlesDelete(...keys: string[]): Promise<void> {
  if (desktopHandlesActive()) {
    for (const key of keys) await desktopHandleDelete(key);
    return;
  }
  await idbHandleDelete(...keys);
}

export async function saveRootHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(handle, ROOT_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadRootHandle(): Promise<FileSystemDirectoryHandle | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(ROOT_KEY);
    req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function saveRootProjectId(projectId: string): Promise<void> {
  await handlesPut(ROOT_PROJECT_ID_KEY, projectId);
}

export async function loadRootProjectId(): Promise<string | null> {
  const value = await handlesGet(ROOT_PROJECT_ID_KEY);
  return typeof value === 'string' && value ? value : null;
}

/** Id stored beside the root handle, or a new one when this folder has none yet. */
export async function rootProjectIdForOpen(preferred?: string): Promise<string> {
  const projectId = preferred || (await loadRootProjectId()) || createLocalProjectId();
  await saveRootProjectId(projectId);
  return projectId;
}

export async function saveRootPath(path: string): Promise<void> {
  await handlesPut(ROOT_PATH_KEY, path);
}

export async function loadRootPath(): Promise<string | null> {
  const value = await handlesGet(ROOT_PATH_KEY);
  return typeof value === 'string' && value ? value : null;
}

export async function clearRootPath(): Promise<void> {
  await handlesDelete(ROOT_PATH_KEY);
}

export async function clearRootHandle(): Promise<void> {
  await idbHandleDelete(ROOT_KEY);
  await handlesDelete(ROOT_PROJECT_ID_KEY);
}

export async function saveCloudLink(link: CloudLinkRecord | null): Promise<void> {
  if (link) await handlesPut(CLOUD_LINK_KEY, link);
  else await handlesDelete(CLOUD_LINK_KEY);
}

export async function loadCloudLink(): Promise<CloudLinkRecord | null> {
  const v = (await handlesGet(CLOUD_LINK_KEY)) as CloudLinkRecord | undefined;
  if (v && typeof v.projectId === 'string' && typeof v.name === 'string') return v;
  return null;
}

export async function saveLastCloudSession(session: CloudLinkRecord | null): Promise<void> {
  if (session) await handlesPut(LAST_CLOUD_SESSION_KEY, session);
  else await handlesDelete(LAST_CLOUD_SESSION_KEY);
}

export async function loadLastCloudSession(): Promise<CloudLinkRecord | null> {
  const v = (await handlesGet(LAST_CLOUD_SESSION_KEY)) as CloudLinkRecord | undefined;
  if (v && typeof v.projectId === 'string' && typeof v.name === 'string') return v;
  return null;
}

export async function saveLastMemorySession(session: MemorySessionRecord | null): Promise<void> {
  if (session) await handlesPut(LAST_MEMORY_SESSION_KEY, session);
  else await handlesDelete(LAST_MEMORY_SESSION_KEY);
}

export async function loadLastMemorySession(): Promise<MemorySessionRecord | null> {
  const v = (await handlesGet(LAST_MEMORY_SESSION_KEY)) as MemorySessionRecord | undefined;
  if (v && typeof v.tempId === 'string' && v.tempId && typeof v.name === 'string') return v;
  return null;
}

function createLocalProjectId(): string {
  return crypto.randomUUID();
}

function normalizeRecent(raw: unknown): {
  projects: RecentProjectRecord[];
  migrated: boolean;
} {
  if (!Array.isArray(raw)) return { projects: [], migrated: false };
  const out: RecentProjectRecord[] = [];
  let migrated = false;
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name : '';
    const lastOpened = typeof rec.lastOpened === 'number' ? rec.lastOpened : 0;
    if (!name || !lastOpened) continue;
    if (rec.kind === 'cloud' && typeof rec.projectId === 'string') {
      out.push({ kind: 'cloud', name, projectId: rec.projectId, lastOpened });
      continue;
    }
    const nativePath = typeof rec.nativePath === 'string' && rec.nativePath ? rec.nativePath : '';
    if (nativePath || rec.handle) {
      const projectId =
        typeof rec.projectId === 'string' && rec.projectId
          ? rec.projectId
          : createLocalProjectId();
      if (rec.projectId !== projectId) migrated = true;
      out.push({
        kind: 'local',
        name,
        projectId,
        ...(rec.handle ? { handle: rec.handle as FileSystemDirectoryHandle } : {}),
        ...(nativePath ? { nativePath } : {}),
        lastOpened,
      });
    }
  }
  return { projects: out, migrated };
}

export async function loadRecentProjects(): Promise<RecentProjectRecord[]> {
  const raw = await handlesGet(RECENT_KEY);
  const { projects, migrated } = normalizeRecent(raw);
  if (migrated) await saveRecentProjects(projects);
  return projects;
}

/** A compare that throws or never settles counts as a different folder. */
export function sameDirectoryEntry(
  stored: FileSystemDirectoryHandle,
  handle: FileSystemDirectoryHandle,
  timeoutMs = SAME_ENTRY_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const compare = Promise.resolve()
    .then(() => stored.isSameEntry(handle))
    .then(
      (same) => same,
      () => false,
    );
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  return Promise.race([compare, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function saveRecentProjects(list: RecentProjectRecord[]): Promise<void> {
  await handlesPut(RECENT_KEY, list.slice(0, MAX_RECENT_PROJECTS));
}

/** Drop one project from the recent list. Does not delete the project itself. */
export async function forgetRecentProject(
  kind: RecentProjectRecord['kind'],
  projectId: string,
): Promise<void> {
  const cur = await loadRecentProjects();
  await saveRecentProjects(cur.filter((item) => !(item.kind === kind && item.projectId === projectId)));
}

export async function rememberRecentProject(
  handle: FileSystemDirectoryHandle,
  name = handle.name,
  preferredProjectId?: string,
): Promise<string> {
  const cur = await loadRecentProjects();
  let projectId = preferredProjectId;
  let matchedId: string | undefined;
  for (const item of cur) {
    if (item.kind !== 'local' || !item.handle) continue;
    if (await sameDirectoryEntry(item.handle, handle)) {
      projectId = item.projectId;
      matchedId = item.projectId;
      break;
    }
  }
  projectId ??= createLocalProjectId();
  const next: RecentProjectRecord[] = [
    { kind: 'local', name, projectId, handle, lastOpened: Date.now() },
  ];
  for (const item of cur) {
    if (matchedId && item.kind === 'local' && item.projectId === matchedId) continue;
    next.push(item);
    if (next.length >= MAX_RECENT_PROJECTS) break;
  }
  await saveRecentProjects(next);
  return projectId;
}

export async function rememberRecentNativeProject(
  nativePath: string,
  name: string,
  preferredProjectId?: string,
): Promise<string> {
  const cur = await loadRecentProjects();
  let projectId = preferredProjectId;
  for (const item of cur) {
    if (item.kind === 'local' && item.nativePath === nativePath) {
      projectId = item.projectId;
      break;
    }
  }
  projectId ??= createLocalProjectId();
  const next: RecentProjectRecord[] = [
    { kind: 'local', name, projectId, nativePath, lastOpened: Date.now() },
  ];
  for (const item of cur) {
    if (item.kind === 'local' && item.nativePath === nativePath) continue;
    next.push(item);
    if (next.length >= MAX_RECENT_PROJECTS) break;
  }
  await saveRecentProjects(next);
  return projectId;
}

export async function rememberRecentCloudProject(projectId: string, name: string): Promise<void> {
  const cur = await loadRecentProjects();
  const next: RecentProjectRecord[] = [
    { kind: 'cloud', name, projectId, lastOpened: Date.now() },
  ];
  for (const item of cur) {
    if (item.kind === 'cloud' && item.projectId === projectId) continue;
    next.push(item);
    if (next.length >= MAX_RECENT_PROJECTS) break;
  }
  await saveRecentProjects(next);
}

type FsPermissionState = 'granted' | 'denied' | 'prompt';

/** A stuck queryPermission must not delay the request that still has the click gesture. */
const QUERY_PERMISSION_TIMEOUT_MS = 1000;
/** A stuck requestPermission must not hold the opening overlay. */
const REQUEST_PERMISSION_TIMEOUT_MS = 15000;

function settleWithin<T>(work: Promise<T> | undefined, fallback: T, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), timeoutMs);
  });
  const result = Promise.resolve(work).then(
    (value) => value,
    () => fallback,
  );
  return Promise.race([result, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export const DIRECTORY_PERMISSION_DENIED =
  'Нет доступа к папке. Разрешите его в запросе браузера.';

/** Chrome refused the stored folder handle and will not show the permission prompt again. */
export class DirectoryPermissionDenied extends Error {
  constructor() {
    super(DIRECTORY_PERMISSION_DENIED);
    this.name = 'DirectoryPermissionDenied';
  }
}

export function isDirectoryPermissionDenied(error: unknown): boolean {
  return error instanceof DirectoryPermissionDenied;
}

/**
 * Ask Chrome for folder access during the click that called this function.
 * `requestPermission` runs before the returned promise is awaited.
 */
export function requestDirectoryPermission(
  handle: FileSystemDirectoryHandle,
  mode: 'read' | 'readwrite' = 'readwrite',
  timeoutMs = REQUEST_PERMISSION_TIMEOUT_MS,
): Promise<boolean> {
  const opts = { mode } as const;
  let requested: Promise<FsPermissionState> | undefined;
  try {
    // @ts-expect-error File System Access permission API
    requested = handle.requestPermission?.(opts);
  } catch {
    return Promise.resolve(false);
  }
  return settleWithin(requested, 'denied' as FsPermissionState, timeoutMs).then((state) => state === 'granted');
}

/** Request folder access, then run `open`. A refusal leaves the current project untouched. */
export async function openWithDirectoryPermission<T>(
  handle: FileSystemDirectoryHandle | undefined,
  open: () => Promise<T>,
  timeoutMs = REQUEST_PERMISSION_TIMEOUT_MS,
): Promise<T> {
  if (!handle) throw new DirectoryPermissionDenied();
  const pending = requestDirectoryPermission(handle, 'readwrite', timeoutMs);
  if (!(await pending)) throw new DirectoryPermissionDenied();
  return open();
}

export async function ensurePermission(
  handle: FileSystemDirectoryHandle,
  mode: 'read' | 'readwrite' = 'readwrite',
  timeouts?: { queryMs?: number; requestMs?: number },
): Promise<boolean> {
  const opts = { mode } as const;
  const queryMs = timeouts?.queryMs ?? QUERY_PERMISSION_TIMEOUT_MS;
  const requestMs = timeouts?.requestMs ?? REQUEST_PERMISSION_TIMEOUT_MS;
  // @ts-expect-error File System Access permission API
  const queried = await settleWithin<FsPermissionState>(handle.queryPermission?.(opts), 'prompt', queryMs);
  if (queried === 'granted') return true;
  // @ts-expect-error File System Access permission API
  const requested = await settleWithin<FsPermissionState>(handle.requestPermission?.(opts), 'denied', requestMs);
  return requested === 'granted';
}

export async function loadHandleValue(key: string): Promise<unknown> {
  return handlesGet(key);
}

export async function saveHandleValue(key: string, value: unknown): Promise<void> {
  await handlesPut(key, value);
}

function projectMessagesKey(projectKey: string): string {
  return `projectMessages:${projectKey}`;
}

function projectModelRequestKey(projectKey: string): string {
  return `projectModelRequest:${projectKey}`;
}

export async function loadProjectModelRequest(
  projectKey: string,
): Promise<ModelRequestSettings | null> {
  const value = await handlesGet(projectModelRequestKey(projectKey));
  return value == null ? null : normalizeModelRequest(value);
}

export async function saveProjectModelRequest(
  projectKey: string,
  value: ModelRequestSettings,
): Promise<void> {
  await handlesPut(projectModelRequestKey(projectKey), value);
}

export async function loadProjectMessages(projectKey: string): Promise<unknown | null> {
  const value = await handlesGet(projectMessagesKey(projectKey));
  return value == null ? null : value;
}

export async function saveProjectMessages(projectKey: string, value: unknown): Promise<void> {
  await handlesPut(projectMessagesKey(projectKey), value);
}

export async function deleteProjectMessages(projectKey: string): Promise<void> {
  await handlesDelete(projectMessagesKey(projectKey));
}

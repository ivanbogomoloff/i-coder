import { isDesktop } from './detect';

const HANDLE_PREFIX = 'handle:';

const memory = new Map<string, string>();
let desktopReady = false;
let writeChain: Promise<void> = Promise.resolve();

function enqueue(work: () => Promise<void>): void {
  writeChain = writeChain.then(work, work);
}

async function invokeKv<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/** Load the desktop SQLite snapshot before the IDE reads settings. */
export async function hydrateDesktopLocalStore(): Promise<void> {
  if (!isDesktop()) return;
  const rows = await invokeKv<[string, string][]>('local_kv_dump');
  memory.clear();
  for (const [key, value] of rows) memory.set(key, value);
  desktopReady = true;
}

export function localStoreReady(): boolean {
  return !isDesktop() || desktopReady;
}

function desktopStoreActive(): boolean {
  return isDesktop() && desktopReady;
}

export function storageGet(key: string): string | null {
  if (desktopStoreActive()) return memory.get(key) ?? null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function storageSet(key: string, value: string): void {
  if (desktopStoreActive()) {
    memory.set(key, value);
    enqueue(async () => {
      try {
        await invokeKv('local_kv_set', { key, value });
      } catch (error) {
        console.error('Failed to save local setting', key, error);
      }
    });
    return;
  }
  localStorage.setItem(key, value);
}

export function storageRemove(key: string): void {
  if (desktopStoreActive()) {
    memory.delete(key);
    enqueue(async () => {
      try {
        await invokeKv('local_kv_delete', { key });
      } catch (error) {
        console.error('Failed to delete local setting', key, error);
      }
    });
    return;
  }
  localStorage.removeItem(key);
}

export function storageClear(): void {
  if (desktopStoreActive()) {
    memory.clear();
    enqueue(async () => {
      try {
        await invokeKv('local_kv_clear');
      } catch (error) {
        console.error('Failed to clear local storage', error);
      }
    });
    return;
  }
  localStorage.clear();
}

function handleKey(key: string): string {
  return HANDLE_PREFIX + key;
}

export async function desktopHandleGet(key: string): Promise<unknown> {
  const raw = storageGet(handleKey(key));
  if (raw == null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

export async function desktopHandleSet(key: string, value: unknown): Promise<void> {
  storageSet(handleKey(key), JSON.stringify(value));
  await writeChain;
}

export async function desktopHandleDelete(key: string): Promise<void> {
  storageRemove(handleKey(key));
  await writeChain;
}

/** Test helper: pretend the desktop snapshot is already loaded. */
export function resetDesktopLocalStoreForTests(entries: Record<string, string> = {}): void {
  memory.clear();
  for (const [key, value] of Object.entries(entries)) memory.set(key, value);
  desktopReady = true;
}

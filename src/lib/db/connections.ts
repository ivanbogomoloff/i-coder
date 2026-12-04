import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { loadHandleValue, saveHandleValue } from '../fs/idb';
import { isDesktop } from '../platform/detect';
import type { DbConnection, DbEngine } from './types';

export type { DbConnection, DbEngine } from './types';

export const dbConnections = writable<DbConnection[]>([]);

/** Connection ids whose open table grid has unsent edits. */
export const dbTabDirty = writable<Record<string, boolean>>({});

function prefsKey(projectKey: string): string {
  return `dbConnections:${projectKey}`;
}

function isEngine(value: unknown): value is DbEngine {
  return value === 'postgresql' || value === 'mariadb';
}

export function normalizeDbConnections(raw: unknown): DbConnection[] {
  if (!raw || typeof raw !== 'object') return [];
  const list = (raw as { connections?: unknown }).connections;
  if (!Array.isArray(list)) return [];
  const out: DbConnection[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id : '';
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    const host = typeof row.host === 'string' ? row.host.trim() : '';
    const user = typeof row.user === 'string' ? row.user : '';
    const database = typeof row.database === 'string' ? row.database : '';
    const password = typeof row.password === 'string' ? row.password : '';
    const port = Number(row.port);
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || seen.has(id)) continue;
    if (!isEngine(row.engine) || !name || !host || !user || !database) continue;
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    seen.add(id);
    out.push({
      id,
      name,
      engine: row.engine,
      host,
      port,
      user,
      password,
      database,
      ssl: row.ssl === true,
    });
  }
  return out;
}

export function copyConnectionName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = tr('modules.db.copyName', { name });
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(tr('modules.db.copyNameN', { name, n }))) n += 1;
  return tr('modules.db.copyNameN', { name, n });
}

export function defaultPort(engine: DbEngine): number {
  return engine === 'mariadb' ? 3306 : 5432;
}

export async function loadDbConnections(projectKey: string): Promise<DbConnection[]> {
  const raw = await loadHandleValue(prefsKey(projectKey));
  const connections = normalizeDbConnections(raw);
  dbConnections.set(connections);
  dbTabDirty.set({});
  return connections;
}

export async function saveDbConnections(projectKey: string, connections: DbConnection[]): Promise<void> {
  const next = normalizeDbConnections({ connections });
  await saveHandleValue(prefsKey(projectKey), { connections: next });
  dbConnections.set(next);
}

export function setDbTabDirty(id: string, dirty: boolean): void {
  dbTabDirty.update((cur) => {
    if (!dirty) {
      if (!(id in cur)) return cur;
      const next = { ...cur };
      delete next[id];
      return next;
    }
    if (cur[id]) return cur;
    return { ...cur, [id]: true };
  });
}

export function resetDbConnections(): void {
  const ids = get(dbConnections).map((conn) => conn.id);
  dbConnections.set([]);
  dbTabDirty.set({});
  if (!isDesktop() || ids.length === 0) return;
  void import('./api').then((mod) => {
    for (const id of ids) void mod.dbClose(id);
  });
}

import { get, writable } from 'svelte/store';
import { storageGet, storageRemove, storageSet } from '../platform/local-store';
import { storageProjectKey } from './env';

export type FileVarMap = Record<string, string>;

/** In-memory mirror; also written to local storage. */
const cache = new Map<string, FileVarMap>();

function storageKey(projectKey: string, filePath: string): string {
  return `httpClient.vars:${storageProjectKey(projectKey)}:${filePath}`;
}

function readStorage(projectKey: string, filePath: string): FileVarMap {
  try {
    const raw = storageGet(storageKey(projectKey, filePath));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: FileVarMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
      else if (v != null) out[k] = String(v);
    }
    return out;
  } catch {
    return {};
  }
}

function writeStorage(projectKey: string, filePath: string, vars: FileVarMap): void {
  try {
    const key = storageKey(projectKey, filePath);
    if (!Object.keys(vars).length) storageRemove(key);
    else storageSet(key, JSON.stringify(vars));
  } catch {
    /* ignore */
  }
}

function cacheKey(projectKey: string, filePath: string): string {
  return `${storageProjectKey(projectKey)}\0${filePath}`;
}

/** Reactive snapshot for the active http file (UI). */
export const httpFileVars = writable<{ projectKey: string; filePath: string; vars: FileVarMap } | null>(
  null,
);

export function getFileVars(projectKey: string, filePath: string): FileVarMap {
  const ck = cacheKey(projectKey, filePath);
  let hit = cache.get(ck);
  if (!hit) {
    hit = readStorage(projectKey, filePath);
    cache.set(ck, hit);
  }
  return { ...hit };
}

export function setFileVars(projectKey: string, filePath: string, vars: FileVarMap): void {
  const next = { ...vars };
  cache.set(cacheKey(projectKey, filePath), next);
  writeStorage(projectKey, filePath, next);
  const cur = get(httpFileVars);
  if (cur && cur.projectKey === projectKey && cur.filePath === filePath) {
    httpFileVars.set({ projectKey, filePath, vars: next });
  }
}

export function watchFileVars(projectKey: string, filePath: string): void {
  httpFileVars.set({ projectKey, filePath, vars: getFileVars(projectKey, filePath) });
}

export function clearFileVars(projectKey: string, filePath: string, name?: string): void {
  if (!name) {
    setFileVars(projectKey, filePath, {});
    return;
  }
  const cur = getFileVars(projectKey, filePath);
  delete cur[name];
  setFileVars(projectKey, filePath, cur);
}

export function remapFileVars(projectKey: string, fromPath: string, toPath: string): void {
  const vars = getFileVars(projectKey, fromPath);
  if (!Object.keys(vars).length) return;
  setFileVars(projectKey, toPath, vars);
  clearFileVars(projectKey, fromPath);
}

export function valueToStored(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

export function maskVarValue(value: string): string {
  if (value.length <= 8) return '••••';
  return `${value.slice(0, 2)}…${value.slice(-2)} (${value.length})`;
}

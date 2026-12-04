import { get, writable } from 'svelte/store';
import { loadHandleValue, saveHandleValue } from '../fs/idb';
import { ui } from '../stores/app';
import { currentProjectKey } from '../stores/project-history';

/** Language ids active for the open project (`lspPrefs:<projectKey>` in IndexedDB). */
export const lspActiveLangs = writable<string[]>([]);

/** Language id → `X.Y.Z`. Missing key means the server default. Same IndexedDB document as `activeLangs`. */
export const lspLangVersions = writable<Record<string, string>>({});

/** Last document read or written, and the project it belongs to. */
let document: unknown;
let documentKey: string | null = null;

function prefsKey(projectKey: string): string {
  return `lspPrefs:${projectKey}`;
}

const LANG_ID = /^[a-z][a-z0-9_-]{0,31}$/;

/** `8.2` and `v8.2.0` become `8.2.0`. Anything else is empty, which means "do not store". */
export function normalizeLanguageVersion(raw: string): string {
  const match = raw.trim().match(/^v?(\d{1,3})\.(\d{1,3})(?:\.(\d{1,4}))?$/);
  if (!match) return '';
  return `${Number(match[1])}.${Number(match[2])}.${match[3] ? Number(match[3]) : 0}`;
}

function normalizeLangs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(item) && !out.includes(item)) out.push(item);
  }
  return out;
}

export type LspPrefsRecord = {
  activeLangs?: string[];
  versions?: Record<string, string>;
};

/**
 * Saved project list, or every globally enabled server when the project has no list yet.
 * An explicit empty list stays empty: the user turned the servers off for this project.
 */
export function activeLangsFromSaved(raw: unknown, connected: readonly string[]): string[] {
  if (raw && typeof raw === 'object' && Array.isArray((raw as { activeLangs?: unknown }).activeLangs)) {
    return normalizeLangs((raw as { activeLangs: unknown }).activeLangs);
  }
  return normalizeLangs(connected);
}

export function versionsFromSaved(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const versions = (raw as { versions?: unknown }).versions;
  if (!versions || typeof versions !== 'object' || Array.isArray(versions)) return {};
  const out: Record<string, string> = {};
  for (const [lang, value] of Object.entries(versions)) {
    if (!LANG_ID.test(lang) || typeof value !== 'string') continue;
    const version = normalizeLanguageVersion(value);
    if (version) out[lang] = version;
  }
  return out;
}

function savedActiveLangs(raw: unknown): string[] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const langs = (raw as { activeLangs?: unknown }).activeLangs;
  return Array.isArray(langs) ? normalizeLangs(langs) : undefined;
}

function record(activeLangs: string[] | undefined, versions: Record<string, string>): LspPrefsRecord {
  const out: LspPrefsRecord = {};
  if (activeLangs !== undefined) out.activeLangs = activeLangs;
  if (Object.keys(versions).length) out.versions = versions;
  return out;
}

/** New language list, keeping versions already stored for the project. */
export function prefsWithActiveLangs(raw: unknown, langs: readonly string[]): LspPrefsRecord {
  return record(normalizeLangs(langs), versionsFromSaved(raw));
}

/**
 * Sets one language version. An empty or invalid version removes the key.
 * Does not invent `activeLangs` when the project has never saved a list.
 */
export function prefsWithVersion(raw: unknown, lang: string, version: string): LspPrefsRecord {
  const versions = versionsFromSaved(raw);
  if (LANG_ID.test(lang)) {
    const next = normalizeLanguageVersion(version);
    if (next) versions[lang] = next;
    else delete versions[lang];
  }
  return record(savedActiveLangs(raw), versions);
}

function connectedLangs(): string[] {
  const lsp = get(ui).lsp ?? {};
  const out: string[] = [];
  for (const [id, conn] of Object.entries(lsp)) {
    if (conn?.enabled && conn.checked) out.push(id);
  }
  return out;
}

function remember(projectKey: string, raw: unknown): void {
  documentKey = projectKey;
  document = raw;
  lspLangVersions.set(versionsFromSaved(raw));
}

async function storedDocument(projectKey: string): Promise<unknown> {
  if (documentKey === projectKey) return document;
  return loadHandleValue(prefsKey(projectKey));
}

export async function loadLspActiveLangs(projectKey: string): Promise<string[]> {
  const raw = await loadHandleValue(prefsKey(projectKey));
  const langs = activeLangsFromSaved(raw, connectedLangs());
  if (currentProjectKey() !== projectKey) return langs;
  remember(projectKey, raw);
  lspActiveLangs.set(langs);
  return langs;
}

/** True when this project saved a list that does not include the language. */
export async function isProjectLanguageOptedOut(projectKey: string, lang: string): Promise<boolean> {
  const raw = await loadHandleValue(prefsKey(projectKey));
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { activeLangs?: unknown }).activeLangs)) return false;
  return !normalizeLangs((raw as { activeLangs: unknown }).activeLangs).includes(lang);
}

export async function saveLspActiveLangs(projectKey: string, langs: string[]): Promise<void> {
  const next = prefsWithActiveLangs(await storedDocument(projectKey), langs);
  if (currentProjectKey() === projectKey) {
    remember(projectKey, next);
    lspActiveLangs.set(next.activeLangs ?? []);
  }
  await saveHandleValue(prefsKey(projectKey), next);
}

export async function saveLspLangVersion(projectKey: string, lang: string, version: string): Promise<void> {
  const next = prefsWithVersion(await storedDocument(projectKey), lang, version);
  if (currentProjectKey() === projectKey) remember(projectKey, next);
  await saveHandleValue(prefsKey(projectKey), next);
}

export function resetLspActiveLangs(): void {
  document = undefined;
  documentKey = null;
  lspActiveLangs.set([]);
  lspLangVersions.set({});
}

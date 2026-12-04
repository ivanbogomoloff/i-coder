import { writable } from 'svelte/store';
import { loadHandleValue, saveHandleValue } from '../fs/idb';

export type TriState = 'no' | 'yes';

/**
 * User override for one folder. `include` decides the whole subtree (nearest explicit wins);
 * `excludeGlobs` drop matching files under this folder and its subfolders.
 */
export type DirIndexRule = {
  include?: boolean;
  excludeGlobs?: string[];
};

export type ProjectEmbeddingPrefs = {
  embedding: TriState;
  reranker: TriState;
  dirs: Record<string, DirIndexRule>;
  /** Model id for /embeddings. Null until the default is resolved and pinned. */
  embeddingModelId: string | null;
  /** Model id for /rerank. Null until the default is resolved and pinned. */
  rerankerModelId: string | null;
};

const DEFAULT: ProjectEmbeddingPrefs = {
  embedding: 'no',
  reranker: 'yes',
  dirs: {},
  embeddingModelId: null,
  rerankerModelId: null,
};

export const embeddingPrefs = writable<ProjectEmbeddingPrefs>({ ...DEFAULT, dirs: {} });

function prefsKey(projectKey: string): string {
  return `embeddingPrefs:${projectKey}`;
}

function noticeKey(projectKey: string): string {
  return `embeddingNoticeSeen:${projectKey}`;
}

function parseTri(value: unknown, fallback: TriState): TriState {
  if (value === 'yes' || value === 'no') return value;
  return fallback;
}

function parseModelId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function parseDirs(value: unknown): Record<string, DirIndexRule> {
  if (!value || typeof value !== 'object') return {};
  const out: Record<string, DirIndexRule> = {};
  for (const [dir, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const rule: DirIndexRule = {};
    if (typeof rec.include === 'boolean') rule.include = rec.include;
    if (Array.isArray(rec.excludeGlobs)) {
      const globs = rec.excludeGlobs.filter((g): g is string => typeof g === 'string' && g.trim() !== '');
      if (globs.length) rule.excludeGlobs = globs;
    }
    if (rule.include !== undefined || rule.excludeGlobs) out[dir] = rule;
  }
  return out;
}

export async function embeddingPrefsExist(projectKey: string): Promise<boolean> {
  const raw = await loadHandleValue(prefsKey(projectKey));
  return !!raw && typeof raw === 'object';
}

export async function loadEmbeddingPrefs(projectKey: string): Promise<ProjectEmbeddingPrefs> {
  const raw = await loadHandleValue(prefsKey(projectKey));
  if (!raw || typeof raw !== 'object') {
    const fresh = { ...DEFAULT, dirs: {} };
    embeddingPrefs.set(fresh);
    return fresh;
  }
  const rec = raw as Record<string, unknown>;
  const prefs: ProjectEmbeddingPrefs = {
    embedding: parseTri(rec.embedding, DEFAULT.embedding),
    reranker: parseTri(rec.reranker, DEFAULT.reranker),
    dirs: parseDirs(rec.dirs),
    embeddingModelId: parseModelId(rec.embeddingModelId),
    rerankerModelId: parseModelId(rec.rerankerModelId),
  };
  embeddingPrefs.set(prefs);
  return prefs;
}

export async function saveEmbeddingPrefs(projectKey: string, prefs: ProjectEmbeddingPrefs): Promise<void> {
  await saveHandleValue(prefsKey(projectKey), prefs);
  embeddingPrefs.set(prefs);
}

export async function loadEmbeddingNoticeSeen(projectKey: string): Promise<boolean> {
  return (await loadHandleValue(noticeKey(projectKey))) === true;
}

export async function saveEmbeddingNoticeSeen(projectKey: string): Promise<void> {
  await saveHandleValue(noticeKey(projectKey), true);
}

export function resetEmbeddingPrefs(): void {
  embeddingPrefs.set({ ...DEFAULT, dirs: {} });
}

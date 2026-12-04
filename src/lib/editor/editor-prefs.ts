import { get, writable } from 'svelte/store';
import { loadHandleValue, saveHandleValue } from '../fs/idb';
import { normalizeIndentType, normalizeTabSize, type IndentType } from './indent';

/** Project editor options. Missing storage means the defaults. */
export type ProjectEditorPrefs = {
  /** Gutter marks for lines that differ from HEAD. */
  gitGutter: boolean;
  indentType: IndentType;
  tabSize: number;
};

const DEFAULT: ProjectEditorPrefs = { gitGutter: true, indentType: 'spaces', tabSize: 4 };

export const editorPrefs = writable<ProjectEditorPrefs>({ ...DEFAULT });

function prefsKey(projectKey: string): string {
  return `editorPrefs:${projectKey}`;
}

export function editorIndentMissing(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return true;
  return !('indentType' in raw) || !('tabSize' in raw);
}

export function normalizeEditorPrefs(
  raw: unknown,
  legacy: { indentType?: unknown; tabSize?: unknown } = {},
): ProjectEditorPrefs {
  const base = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const gitGutter = typeof base.gitGutter === 'boolean' ? base.gitGutter : DEFAULT.gitGutter;
  const indentType = 'indentType' in base ? normalizeIndentType(base.indentType) : normalizeIndentType(legacy.indentType);
  const tabSize = 'tabSize' in base ? normalizeTabSize(base.tabSize) : normalizeTabSize(legacy.tabSize);
  return { gitGutter, indentType, tabSize };
}

export async function loadEditorPrefs(projectKey: string): Promise<ProjectEditorPrefs> {
  const raw = await loadHandleValue(prefsKey(projectKey));
  let legacy: { indentType?: unknown; tabSize?: unknown } = {};
  const migrate = editorIndentMissing(raw);
  if (migrate) {
    const { ui } = await import('../stores/app');
    const current = get(ui);
    legacy = { indentType: current.indentType, tabSize: current.tabSize };
  }
  const prefs = normalizeEditorPrefs(raw, legacy);
  if (migrate) await saveHandleValue(prefsKey(projectKey), prefs);
  editorPrefs.set(prefs);
  return prefs;
}

export async function saveEditorPrefs(
  projectKey: string,
  patch: Partial<ProjectEditorPrefs>,
): Promise<void> {
  const next = normalizeEditorPrefs({ ...get(editorPrefs), ...patch });
  await saveHandleValue(prefsKey(projectKey), next);
  editorPrefs.set(next);
}

export function resetEditorPrefs(): void {
  editorPrefs.set({ ...DEFAULT });
}

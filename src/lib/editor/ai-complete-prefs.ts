import { writable } from 'svelte/store';
import { loadHandleValue, saveHandleValue } from '../fs/idb';

/** Project choice of the model that serves inline autocomplete. */
export type ProjectAutocompletePrefs = {
  modelId: string | null;
};

const DEFAULT: ProjectAutocompletePrefs = { modelId: null };

export const autocompletePrefs = writable<ProjectAutocompletePrefs>({ ...DEFAULT });

function prefsKey(projectKey: string): string {
  return `autocompletePrefs:${projectKey}`;
}

export function normalizeAutocompletePrefs(raw: unknown): ProjectAutocompletePrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT };
  const id = (raw as { modelId?: unknown }).modelId;
  if (typeof id !== 'string' || id.trim() === '') return { ...DEFAULT };
  return { modelId: id };
}

export async function loadAutocompletePrefs(projectKey: string): Promise<ProjectAutocompletePrefs> {
  const prefs = normalizeAutocompletePrefs(await loadHandleValue(prefsKey(projectKey)));
  autocompletePrefs.set(prefs);
  return prefs;
}

export async function saveAutocompletePrefs(
  projectKey: string,
  prefs: ProjectAutocompletePrefs,
): Promise<void> {
  const next = normalizeAutocompletePrefs(prefs);
  await saveHandleValue(prefsKey(projectKey), next);
  autocompletePrefs.set(next);
}

export function resetAutocompletePrefs(): void {
  autocompletePrefs.set({ ...DEFAULT });
}

import { get, writable } from 'svelte/store';
import type { EditorPaneId } from '../types';

/** Session flag for one open tab. Not persisted. */
export function aiCompleteKey(pane: EditorPaneId, path: string): string {
  return `${pane}\0${path}`;
}

export const aiCompleteEnabled = writable<ReadonlySet<string>>(new Set());

function update(mutator: (next: Set<string>) => void): void {
  const next = new Set(get(aiCompleteEnabled));
  mutator(next);
  aiCompleteEnabled.set(next);
}

export function setAiCompleteEnabled(pane: EditorPaneId, path: string, on: boolean): void {
  update((next) => {
    const key = aiCompleteKey(pane, path);
    if (on) next.add(key);
    else next.delete(key);
  });
}

/**
 * Drop the flag when a tab closes.
 * Omit `pane` to clear the file in both groups.
 */
export function clearAiCompleteTab(path: string, pane?: EditorPaneId): void {
  update((next) => {
    if (pane !== 'split') next.delete(aiCompleteKey('main', path));
    if (pane !== 'main') next.delete(aiCompleteKey('split', path));
  });
}

/**
 * «Закрыть остальные» leaves one tab and lands it on the main pane.
 * Keep the flag only if that file had it in either pane.
 */
export function collapseAiCompleteTo(keepPath: string | null): void {
  update((next) => {
    const keep =
      !!keepPath &&
      (next.has(aiCompleteKey('main', keepPath)) || next.has(aiCompleteKey('split', keepPath)));
    next.clear();
    if (keep && keepPath) next.add(aiCompleteKey('main', keepPath));
  });
}

export function clearAllAiComplete(): void {
  if (get(aiCompleteEnabled).size === 0) return;
  aiCompleteEnabled.set(new Set());
}

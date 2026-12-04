import { writable } from 'svelte/store';
import { loadHandleValue, saveHandleValue } from '../fs/idb';
import { EMPTY_PHP_DETECT, type FrameworkFlags, type PhpDetect } from './detect';

/** How Laravel LSP finds the PHP that indexes routes, config and facades. */
export type LaravelPhpMode = 'local' | 'sail' | 'docker';

export type FrameworkPrefs = FrameworkFlags & {
  /** Download and run laravel-lsp. Missing stored value means on. */
  laravelLsp: boolean;
  laravelPhpMode: LaravelPhpMode;
  /** Shell-like command. Empty for local means auto-detect; required for docker. */
  laravelPhpCommand: string;
};

const DEFAULT: FrameworkPrefs = {
  symfony: false,
  laravel: false,
  laravelLsp: true,
  laravelPhpMode: 'local',
  laravelPhpCommand: '',
};

/** Integration switches for the open project. */
export const frameworkPrefs = writable<FrameworkPrefs>({ ...DEFAULT });

/** Last heuristic result for the open project. Drives the settings hint and PHP search rules. */
export const phpDetect = writable<PhpDetect>({ ...EMPTY_PHP_DETECT });

/**
 * Bumped when a toast (or anything else) asks to show the Frameworks section.
 * Zero means the user has not asked, so opening settings stays on the default section.
 */
export const frameworkSettingsRequest = writable(0);

function prefsKey(projectKey: string): string {
  return `frameworkPrefs:${projectKey}`;
}

function noticeKey(projectKey: string): string {
  return `frameworkNoticeSeen:${projectKey}`;
}

const PHP_MODES: readonly LaravelPhpMode[] = ['local', 'sail', 'docker'];

export function normalizeFrameworkPrefs(raw: unknown): FrameworkPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT };
  const rec = raw as {
    symfony?: unknown;
    laravel?: unknown;
    laravelLsp?: unknown;
    laravelPhpMode?: unknown;
    laravelPhpCommand?: unknown;
  };
  const mode = PHP_MODES.includes(rec.laravelPhpMode as LaravelPhpMode)
    ? (rec.laravelPhpMode as LaravelPhpMode)
    : 'local';
  const command = typeof rec.laravelPhpCommand === 'string' ? rec.laravelPhpCommand.trim() : '';
  return {
    symfony: rec.symfony === true,
    laravel: rec.laravel === true,
    laravelLsp: rec.laravelLsp !== false,
    laravelPhpMode: mode,
    laravelPhpCommand: command.slice(0, 400),
  };
}

export async function loadFrameworkPrefs(projectKey: string): Promise<FrameworkPrefs> {
  const prefs = normalizeFrameworkPrefs(await loadHandleValue(prefsKey(projectKey)));
  frameworkPrefs.set(prefs);
  return prefs;
}

export async function saveFrameworkPrefs(projectKey: string, prefs: FrameworkPrefs): Promise<void> {
  const next = normalizeFrameworkPrefs(prefs);
  await saveHandleValue(prefsKey(projectKey), next);
  frameworkPrefs.set(next);
  void import('../lsp/laravel').then((m) => m.syncLaravelLsp());
}

export async function loadFrameworkNoticeSeen(projectKey: string): Promise<boolean> {
  return (await loadHandleValue(noticeKey(projectKey))) === true;
}

export async function saveFrameworkNoticeSeen(projectKey: string): Promise<void> {
  await saveHandleValue(noticeKey(projectKey), true);
}

export function resetFrameworkPrefs(): void {
  frameworkPrefs.set({ ...DEFAULT });
  phpDetect.set({ ...EMPTY_PHP_DETECT });
}

/** Open project settings on the Frameworks section. */
export function openFrameworkSettings(): void {
  frameworkSettingsRequest.update((n) => n + 1);
  void import('../fs/editor').then((m) => m.openSettingsTab('project'));
}

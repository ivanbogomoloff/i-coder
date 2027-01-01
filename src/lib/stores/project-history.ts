import type { ModelRequestSettings } from '../types';
import { loadProjectMessages, loadProjectModelRequest, saveProjectMessages, saveProjectModelRequest } from '../fs/idb';
import { defaultModelRequest } from '../llm/model-request';
import { derived } from 'svelte/store';
import { modelRequest } from './app';
import { activateChatArchive, deactivateChatArchive } from './chat-archive';
import {
  normalizeProjectChat,
  onProjectChatChange,
  replaceProjectChat,
  resetChatSessions,
  snapshotProjectChat,
} from './chat-sessions';

let activeProjectKey: string | null = null;
let writeQueue = Promise.resolve();
let requestQueue = Promise.resolve();

function queueSave(projectKey: string, value: unknown) {
  writeQueue = writeQueue
    .then(() => saveProjectMessages(projectKey, value))
    .catch((error) => {
      console.error('Failed to save project chat history:', error);
    });
}

function queueSaveRequest(projectKey: string, value: ModelRequestSettings) {
  requestQueue = requestQueue
    .then(() => saveProjectModelRequest(projectKey, value))
    .catch((error) => {
      console.error('Failed to save project model request:', error);
    });
}

onProjectChatChange((doc) => {
  if (!activeProjectKey) return;
  queueSave(activeProjectKey, doc);
});

modelRequest.subscribe((value) => {
  if (!activeProjectKey) return;
  queueSaveRequest(activeProjectKey, value);
});

export async function activateProjectHistory(projectKey: string): Promise<void> {
  activeProjectKey = null;
  deactivateChatArchive();
  const stored = await loadProjectMessages(projectKey);

  const savedRequest = await loadProjectModelRequest(projectKey);
  const doc = normalizeProjectChat(stored, null, {
    request: savedRequest ?? defaultModelRequest(),
  });
  const storedMigrated =
    !!stored &&
    typeof stored === 'object' &&
    !Array.isArray(stored) &&
    (stored as { generalDefaultMigrated?: unknown }).generalDefaultMigrated === true;
  if (stored == null || Array.isArray(stored) || (doc.generalDefaultMigrated === true && !storedMigrated)) {
    queueSave(projectKey, doc);
  }
  replaceProjectChat(doc);
  activeProjectKey = projectKey;
  await activateChatArchive(projectKey);
  void import('./plan-archive').then((m) => m.loadPlanArchiveForProject(projectKey));
  // Before fsReady/reindex: search exclude must be loaded so the first index walk skips them.
  const { loadSearchExcludePrefs } = await import('../search/exclude-prefs');
  await loadSearchExcludePrefs(projectKey);
  const { loadSearchRules } = await import('../search/rules');
  await loadSearchRules(projectKey);
  const { loadFrameworkPrefs } = await import('../php/prefs');
  await loadFrameworkPrefs(projectKey);
  const { loadAutomationPrefs } = await import('../automation/prefs');
  await loadAutomationPrefs(projectKey);
  const { loadDbConnections } = await import('../db/connections');
  await loadDbConnections(projectKey);
  const { loadSshConnections } = await import('../ssh/connections');
  await loadSshConnections(projectKey);
  const { clearAllAiComplete } = await import('../editor/ai-complete-session');
  clearAllAiComplete();
  const { loadAutocompletePrefs } = await import('../editor/ai-complete-prefs');
  await loadAutocompletePrefs(projectKey);
  const { loadEditorPrefs } = await import('../editor/editor-prefs');
  await loadEditorPrefs(projectKey);
  void startIndexWhenReady(projectKey);
}

/**
 * Embedding (and its recommendation toast) starts only when the project is fully open:
 * the workspace is shown (fsReady) and the «Открытие проекта…» overlay is gone
 * (workspaceBusy === null). A restore that fails midway never starts indexing behind Welcome.
 */
async function startIndexWhenReady(projectKey: string): Promise<void> {
  const { fsReady, workspaceBusy } = await import('../fs/store');
  const projectOpened = derived([fsReady, workspaceBusy], ([$ready, $busy]) => $ready && $busy === null);
  await new Promise<void>((resolve) => {
    let unsub: (() => void) | undefined;
    unsub = projectOpened.subscribe((opened) => {
      if (!opened) return;
      resolve();
      queueMicrotask(() => unsub?.());
    });
  });
  // Another project was activated or the workspace was closed meanwhile.
  if (currentProjectKey() !== projectKey) return;
  const { onProjectOpened } = await import('../embedding/service');
  await onProjectOpened(projectKey);
}

export function currentProjectKey(): string | null {
  return activeProjectKey;
}

export function deactivateProjectHistory(): void {
  activeProjectKey = null;
  deactivateChatArchive();
  void import('./plan-archive').then((m) => m.clearPlanArchiveStore());
  resetChatSessions();
  modelRequest.set(defaultModelRequest());
  void import('../embedding/prefs').then((m) => m.resetEmbeddingPrefs());
  void import('../search/exclude-prefs').then((m) => m.resetSearchExcludePrefs());
  void import('../search/rules').then((m) => m.resetSearchRules());
  void import('../php/prefs').then((m) => m.resetFrameworkPrefs());
  void import('../automation/prefs').then((m) => m.resetAutomationPrefs());
  void import('../db/connections').then((m) => m.resetDbConnections());
  void import('../ssh/connections').then((m) => m.resetSshConnections());
  void import('../ssh/tree').then((m) => m.resetRemoteTree());
  void import('../editor/ai-complete-prefs').then((m) => m.resetAutocompletePrefs());
  void import('../editor/editor-prefs').then((m) => m.resetEditorPrefs());
  void import('../editor/ai-complete-session').then((m) => m.clearAllAiComplete());
}

export function projectChatSnapshot() {
  return snapshotProjectChat();
}

export async function flushProjectHistory(): Promise<void> {
  await writeQueue;
  await requestQueue;
}

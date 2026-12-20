import { writable, derived, get } from 'svelte/store';
import type { ChatMessage, ChatMode, LlmModel, ModelRequestSettings, ProjectPersist, UiState } from '../types';
import { defaultWebSearchSettings, type WebSearchSettings } from '../web-search/types';
import { isDesktop } from '../platform/detect';
import { defaultModelRequest } from '../llm/model-request';
import { thinkingSupported, type StreamPhase } from '../llm/icoder-stream';
import {
  ICODER_LITE_BUILTIN_ID,
  ensureIcoderInModels,
  isIcoderBuiltin,
  normalizeModelSecurity,
  normalizeReplyLanguage,
} from '../types';
import { enabled } from '../product/features';
import {
  defaultPersist,
  loadPersist,
  savePersist,
  parseModelsSettings,
  normalizeChatHistoryLimit,
  currentGeneralDefaultMigrated,
  type ModelsSettingsExport,
} from './persist';
import { setLocale } from '../i18n';
import { planState } from './plan-state';
import { DEFAULT_SKILL_FOLDERS } from '../skills/folders';

export type { ModelsSettingsExport };
export { parseModelsSettings };

const initial = loadPersist();

function persistAll(partial: Partial<ProjectPersist>) {
  const next: ProjectPersist = {
    version: 1,
    models: get(models),
    activeModelId: get(activeModelId),
    chatMode: get(chatMode),
    ui: get(ui),
    webSearch: get(webSearch),
    sequentialAgentMode: get(sequentialAgentMode),
    chatHistoryLimit: get(chatHistoryLimit),
    skillFolders: get(skillFolders),
    ...(currentGeneralDefaultMigrated() ? { generalDefaultMigrated: true } : {}),
    ...partial,
  };
  savePersist(next);
}

export const models = writable<LlmModel[]>(initial.models);
export const activeModelId = writable<string | null>(initial.activeModelId);
export const chatMode = writable<ChatMode>(initial.chatMode);
/** Per-project sampling presets. Saved with the open project, not in localStorage. */
export const modelRequest = writable<ModelRequestSettings>(defaultModelRequest());
export const messages = writable<ChatMessage[]>([]);
export const ui = writable<UiState>(initial.ui);
export const workspaceName = writable<string | null>(null);
export const webSearch = writable<WebSearchSettings>(initial.webSearch ?? defaultWebSearchSettings(isDesktop()));
export const sequentialAgentMode = writable<boolean>(initial.sequentialAgentMode === true);
export const chatHistoryLimit = writable<number>(normalizeChatHistoryLimit(initial.chatHistoryLimit));
export const skillFolders = writable<string>(initial.skillFolders ?? DEFAULT_SKILL_FOLDERS);
/** Ephemeral generation phase shared by every agent entry point. */
export const agentStreamPhase = writable<StreamPhase | null>(null);

export const activeModel = derived([models, activeModelId], ([$models, $id]) =>
  $models.find((m) => m.id === $id) ?? null,
);

models.subscribe((v) => persistAll({ models: v }));
activeModelId.subscribe((v) => persistAll({ activeModelId: v }));
chatMode.subscribe((v) => persistAll({ chatMode: v }));
setLocale(initial.ui.locale);
ui.subscribe((v) => {
  setLocale(v.locale);
  persistAll({ ui: v });
});
webSearch.subscribe((v) => persistAll({ webSearch: v }));
sequentialAgentMode.subscribe((v) => persistAll({ sequentialAgentMode: v }));
chatHistoryLimit.subscribe((v) => persistAll({ chatHistoryLimit: v }));
skillFolders.subscribe((v) => persistAll({ skillFolders: v }));

let onSessionReset: (() => void) | null = null;
let onModelRetarget: ((fromId: string, toId: string | null) => void) | null = null;

export function bindSessionReset(fn: () => void) {
  onSessionReset = fn;
}

/** Sessions keep their own model. A deleted model is rewritten to the fallback. */
export function bindModelRetarget(fn: (fromId: string, toId: string | null) => void) {
  onModelRetarget = fn;
}

export function upsertModel(model: LlmModel) {
  if (isIcoderBuiltin(model)) {
    models.update((list) => {
      const next = list.map((item) => {
        if (item.id !== model.id && item.provider !== model.provider) return item;
        const patched = { ...item, replyLanguage: normalizeReplyLanguage(model.replyLanguage) };
        const security = normalizeModelSecurity(model.security);
        if (security) patched.security = security;
        else delete patched.security;
        return patched;
      });
      return ensureIcoderInModels(next, get(activeModelId)).models;
    });
    return;
  }
  models.update((list) => {
    const idx = list.findIndex((m) => m.id === model.id);
    if (idx === -1) {
      const { models: next } = ensureIcoderInModels([...list, model], get(activeModelId));
      return next;
    }
    const next = [...list];
    next[idx] = model;
    return ensureIcoderInModels(next, get(activeModelId)).models;
  });
  activeModelId.update((id) => id ?? model.id);
}

export function deleteModel(id: string) {
  const target = get(models).find((m) => m.id === id);
  if (!target || isIcoderBuiltin(target)) return;
  models.update((list) => {
    const filtered = list.filter((m) => m.id !== id);
    return ensureIcoderInModels(filtered, get(activeModelId) === id ? null : get(activeModelId))
      .models;
  });
  const fallback = enabled('icoderModels') ? ICODER_LITE_BUILTIN_ID : (get(models)[0]?.id ?? null);
  activeModelId.update((cur) => (cur === id ? fallback : cur));
  onModelRetarget?.(id, fallback);
}

export function exportModelsSettings(): ModelsSettingsExport {
  return {
    version: 1,
    models: get(models),
    activeModelId: get(activeModelId),
  };
}

export function importModelsSettings(data: ModelsSettingsExport): void {
  const ensured = ensureIcoderInModels(data.models, data.activeModelId);
  models.set(ensured.models);
  activeModelId.set(ensured.activeModelId);
}

export function appendMessage(msg: ChatMessage) {
  messages.update((m) => [...m, msg]);
}

export function removeMessage(id: string) {
  messages.update((m) => m.filter((msg) => msg.id !== id));
}

export function clearMessages() {
  messages.set([]);
}

/** Drop chat, models and layout held in memory after another user takes this browser. */
export function resetSessionStores(): void {
  const fresh = defaultPersist();
  models.set(fresh.models);
  activeModelId.set(fresh.activeModelId);
  chatMode.set(fresh.chatMode);
  modelRequest.set(defaultModelRequest());
  thinkingSupported.set(null);
  messages.set([]);
  ui.set(fresh.ui);
  skillFolders.set(fresh.skillFolders ?? DEFAULT_SKILL_FOLDERS);
  workspaceName.set(null);
  planState.set(null);
  onSessionReset?.();
}

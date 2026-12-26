import type {
  ProjectPersist,
  UiState,
  LlmModel,
  PersistedPlan,
  PersistedPlanTask,
  PlanStatus,
  PlanTaskProgress,
  EditorSplit,
  EditorPaneId,
  ChatMode,
  ProviderId,
} from '../types';
import { normalizePlanQuestions } from '../agent/plan-questions';
import {
  defaultProxyUrlFor,
  createIcoderLiteBuiltinModel,
  createIcoderProBuiltinModel,
  ensureIcoderInModels,
  isIcoderFamily,
  isProviderId,
  ICODER_LITE_BUILTIN_ID,
  normalizeDiffViewMode,
  normalizeFolderViewMode,
  normalizeModelSecurity,
  normalizeReplyLanguage,
  type ReplyLanguage,
} from '../types';
import { getDefaultLocale, enabled } from '../product/features';
import { normalizeLocale } from '../i18n/types';
import { normalizeIndentType, normalizeTabSize } from '../editor/indent';
import { DB_DDL_PREFIX, DB_TAB_PREFIX } from '../db/tab';
import { isFolderTab } from '../fs/folder-tab';
import { isCommitDiffTab } from '../git/commit-diff-id';
import { isCommitSearchTab } from '../git/commit-search-id';
import { isReferencesTab } from '../lsp/references-id';
import { isFolderSearchTab } from '../search/folder-search-tab';
import { normalizeLiveTemplates } from '../editor/live-templates';
import { normalizeLspSettings } from '../lsp/settings';
import { normalizeEditorTheme } from '../editor/themes';
import {
  normalizeEditorFont,
  normalizeFontSize,
  normalizeIdeFont,
  normalizeIdeTheme,
  normalizeUiFont,
} from '../appearance';
import { normalizeHeaderMap, normalizePayloadMap } from '../llm/extra';
import { defaultChatMode, normalizeChatMode } from '../chat-mode';
import { isDesktop } from '../platform/detect';
import { storageGet, storageRemove, storageSet } from '../platform/local-store';
import { normalizeWebSearchSettings } from '../web-search/settings';
import { DEFAULT_SKILL_FOLDERS, normalizeSkillFolders } from '../skills/folders';
import { defaultWebSearchSettings } from '../web-search/types';

/** Mirror of editor virtual tabs — avoid importing editor (persist ← app ← editor cycle). */
const SETTINGS_TAB = '__settings__';
const PLAN_TAB = '__plan__';

const SETTINGS_KEY = 'ai-coder:settings';
const LEGACY_PROJECT_KEY = 'ai-context:project';

export { SETTINGS_KEY, LEGACY_PROJECT_KEY };

export const defaultUi = (): UiState => ({
  leftWidth: 260,
  rightWidth: 480,
  leftVisible: true,
  rightVisible: true,
  editorVisible: true,
  openTabs: [],
  activeTab: null,
  split: null,
  focusedPane: 'main',
  splitRatio: 0.5,
  editorTheme: 'github-light',
  ideTheme: 'github-light',
  ideFont: 'jetbrains-mono',
  ideFontSize: 'default',
  editorFont: 'jetbrains-mono',
  editorFontSize: 'default',
  chatFont: 'jetbrains-mono',
  chatFontSize: 'default',
  treeFont: 'jetbrains-mono',
  treeFontSize: 'default',
  projectSearchEnabled: true,
  jumpNavHidden: false,
  editorTabsNoScroll: false,
  indentType: 'spaces',
  tabSize: 4,
  liveTemplates: [],
  lsp: {},
  diffViewMode: 'inline',
  folderViewMode: 'list',
  terminalVisible: false,
  terminalHeight: 280,
  locale: getDefaultLocale(),
});

export const TERMINAL_HEIGHT_MIN = 120;
export const TERMINAL_HEIGHT_MAX = 800;

export function normalizeTerminalHeight(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 280;
  return Math.min(TERMINAL_HEIGHT_MAX, Math.max(TERMINAL_HEIGHT_MIN, Math.round(n)));
}

function isVirtualPersistTab(path: string): boolean {
  return (
    path === SETTINGS_TAB ||
    path === PLAN_TAB ||
    path.startsWith(`${PLAN_TAB}:`) ||
    path.startsWith(DB_TAB_PREFIX) ||
    path.startsWith(DB_DDL_PREFIX) ||
    isFolderTab(path) ||
    isCommitDiffTab(path) ||
    isCommitSearchTab(path) ||
    isReferencesTab(path) ||
    isFolderSearchTab(path)
  );
}

/** Drop settings/plan from the right group; clear empty/invalid split. */
export function normalizeEditorSplit(raw: unknown): EditorSplit | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (!Array.isArray(s.tabs)) return null;
  const tabs = s.tabs.filter(
    (p): p is string => typeof p === 'string' && p.length > 0 && !isVirtualPersistTab(p),
  );
  if (!tabs.length) return null;
  const activeRaw = s.active;
  const active =
    typeof activeRaw === 'string' && tabs.includes(activeRaw)
      ? activeRaw
      : tabs[tabs.length - 1] ?? null;
  return { tabs, active };
}

export function normalizeFocusedPane(raw: unknown): EditorPaneId {
  return raw === 'split' ? 'split' : 'main';
}

export function normalizeSplitRatio(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0.5;
  return Math.min(0.8, Math.max(0.2, n));
}

export const DEFAULT_CHAT_HISTORY_LIMIT = 3;
export const MAX_CHAT_HISTORY_LIMIT = 100;

/** Whole number from 0 to 100. Empty or invalid values use the default of 3. */
export function normalizeChatHistoryLimit(raw: unknown): number {
  if (raw == null || raw === '') return DEFAULT_CHAT_HISTORY_LIMIT;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0) return DEFAULT_CHAT_HISTORY_LIMIT;
  return Math.min(MAX_CHAT_HISTORY_LIMIT, Math.floor(n));
}

/** Remembered across saves so a later explicit «Агент (код)» is not migrated again. */
let rememberedGeneralDefaultMigrated = false;

export function currentGeneralDefaultMigrated(): boolean {
  return rememberedGeneralDefaultMigrated;
}

export const defaultPersist = (): ProjectPersist => {
  const desktop = isDesktop();
  const icoder = enabled('icoderModels');
  return {
    version: 1,
    models: icoder ? [createIcoderLiteBuiltinModel(), createIcoderProBuiltinModel()] : [],
    activeModelId: icoder ? ICODER_LITE_BUILTIN_ID : null,
    chatMode: defaultChatMode(),
    ui: defaultUi(),
    webSearch: defaultWebSearchSettings(desktop),
    sequentialAgentMode: false,
    chatHistoryLimit: DEFAULT_CHAT_HISTORY_LIMIT,
    skillFolders: DEFAULT_SKILL_FOLDERS,
    ...(desktop ? { generalDefaultMigrated: true } : {}),
  };
};

function normalizeSequentialAgentMode(raw: unknown): boolean {
  return raw === true;
}

function normalizePlanTask(raw: unknown): PersistedPlanTask | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  if (typeof t.id !== 'string' || typeof t.action !== 'string') return null;
  if (typeof t.filePath !== 'string' || typeof t.description !== 'string') return null;
  const progress: PlanTaskProgress =
    t.progress === 'pending' || t.progress === 'in_progress' || t.progress === 'completed'
      ? t.progress
      : t.completed
        ? 'completed'
        : 'pending';
  return {
    id: t.id,
    action: t.action,
    filePath: t.filePath,
    description: t.description,
    completed: progress === 'completed',
    progress,
  };
}

/** Validate persisted plan. `executing` survives reload so a paused run can continue. */
export function normalizePlan(raw: unknown): PersistedPlan | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.markdown !== 'string') return null;
  if (!Array.isArray(p.tasks)) return null;
  const tasks = p.tasks.map(normalizePlanTask).filter((t): t is PersistedPlanTask => t != null);
  if (tasks.length !== p.tasks.length) return null;
  const statusRaw = p.status;
  let status: PlanStatus =
    statusRaw === 'drafting' ||
    statusRaw === 'ready' ||
    statusRaw === 'executing' ||
    statusRaw === 'completed'
      ? statusRaw
      : 'ready';
  const id = typeof p.id === 'string' && p.id.trim() ? p.id.trim() : undefined;
  const questions = normalizePlanQuestions(p.questions);
  if (questions?.length && status === 'ready') status = 'drafting';
  return {
    ...(id ? { id } : {}),
    markdown: p.markdown,
    tasks,
    status,
    ...(questions?.length ? { questions } : {}),
  };
}

/** Portable slice: models + active selection only (no chat / workspace). */
export type ModelsSettingsExport = {
  version: 1;
  models: LlmModel[];
  activeModelId: string | null;
};

function resolvePersistedProvider(raw: unknown): ProviderId {
  if (isProviderId(raw)) return raw;
  // Removed BYOK providers (yandex, openrouter, …) → OpenAI-compatible protocol.
  if (typeof raw === 'string' && raw.trim()) return 'openai';
  return 'openai';
}

function normalizeImportedModel(raw: unknown, legacyReply?: ReplyLanguage): LlmModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== 'string' || !m.id) return null;
  if (typeof m.name !== 'string') return null;
  if (typeof m.provider !== 'string') return null;
  if (typeof m.baseURL !== 'string') return null;
  if (typeof m.modelId !== 'string') return null;
  if (typeof m.apiKey !== 'string') return null;
  const contextWindow =
    m.contextWindow == null
      ? null
      : typeof m.contextWindow === 'number' && Number.isFinite(m.contextWindow) && m.contextWindow > 0
        ? Math.floor(m.contextWindow)
        : null;
  const folderId = typeof m.folderId === 'string' && m.folderId ? m.folderId : undefined;
  const provider = resolvePersistedProvider(m.provider);
  const headers = normalizeHeaderMap(m.headers);
  const payload = normalizePayloadMap(m.payload);
  return {
    id: m.id,
    name: m.name,
    provider,
    baseURL: m.baseURL,
    modelId: m.modelId,
    apiKey: m.apiKey,
    proxyUrl: typeof m.proxyUrl === 'string' ? m.proxyUrl : defaultProxyUrlFor(provider),
    contextWindow,
    ...(headers ? { headers } : {}),
    ...(payload ? { payload } : {}),
    ...(boundedInt(m.agentStepLimit, 1, 100) != null
      ? { agentStepLimit: boundedInt(m.agentStepLimit, 1, 100) }
      : {}),
    ...(boundedInt(m.nudgeLimit, 0, 20) != null
      ? { nudgeLimit: boundedInt(m.nudgeLimit, 0, 20) }
      : {}),
    ...(m.imageSupport === true ? { imageSupport: true } : {}),
    ...(m.embedding === true ? { embedding: true } : {}),
    ...(m.reranker === true ? { reranker: true } : {}),
    ...(m.fimSupport === true ? { fimSupport: true } : {}),
    ...(m.fileEditMode === 'line-patches' ? { fileEditMode: 'line-patches' as const } : {}),
    ...(boundedInt(m.requestPauseSeconds, 0, 300) != null
      ? { requestPauseSeconds: boundedInt(m.requestPauseSeconds, 0, 300) }
      : {}),
    ...(boundedInt(m.retryAttempts, 0, 10) != null
      ? { retryAttempts: boundedInt(m.retryAttempts, 0, 10) }
      : {}),
    ...(boundedInt(m.retryBackoffSeconds, 0, 300) != null
      ? { retryBackoffSeconds: boundedInt(m.retryBackoffSeconds, 0, 300) }
      : {}),
    ...(typeof m.oauthFile === 'string' && m.oauthFile.trim()
      ? { oauthFile: m.oauthFile.trim() }
      : {}),
    ...replyLanguageField(provider, m.replyLanguage, legacyReply),
    ...securityField(m.security),
    folderId,
  };
}

function securityField(raw: unknown): { security: NonNullable<LlmModel['security']> } | Record<string, never> {
  const security = normalizeModelSecurity(raw);
  return security ? { security } : {};
}

function replyLanguageField(
  provider: ProviderId,
  raw: unknown,
  legacyReply?: ReplyLanguage,
): { replyLanguage: ReplyLanguage } | Record<string, never> {
  if (raw === 'en' || raw === 'ru') return { replyLanguage: raw };
  if (isIcoderFamily(provider)) return {};
  if (legacyReply) return { replyLanguage: legacyReply };
  return {};
}

function boundedInt(raw: unknown, min: number, max: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

/** Parse and validate a models-settings JSON payload. Returns null if invalid. */
export function parseModelsSettings(raw: unknown): ModelsSettingsExport | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) return null;
  if (!Array.isArray(o.models)) return null;
  const models: LlmModel[] = [];
  for (const item of o.models) {
    const m = normalizeImportedModel(item);
    if (!m) return null;
    models.push(m);
  }
  const activeRaw = o.activeModelId;
  let activeModelId: string | null = null;
  if (typeof activeRaw === 'string' && models.some((m) => m.id === activeRaw)) {
    activeModelId = activeRaw;
  } else if (activeRaw === null || activeRaw === undefined || activeRaw === '') {
    activeModelId = null;
  } else if (typeof activeRaw === 'string') {
    activeModelId = null;
  } else {
    return null;
  }
  const ensured = ensureIcoderInModels(models, activeModelId);
  return { version: 1, models: ensured.models, activeModelId: ensured.activeModelId };
}

function finishPersist(state: ProjectPersist): ProjectPersist {
  rememberedGeneralDefaultMigrated = state.generalDefaultMigrated === true;
  return state;
}

export function loadPersist(): ProjectPersist {
  try {
    storageRemove(LEGACY_PROJECT_KEY);
  } catch {
    /* private mode */
  }
  try {
    const raw = storageGet(SETTINGS_KEY);
    if (!raw) return finishPersist(defaultPersist());
    const parsed = JSON.parse(raw) as ProjectPersist;
    if (parsed?.version !== 1) return finishPersist(defaultPersist());
    const rawUi = (parsed.ui ?? {}) as Partial<UiState> & { replyLanguage?: unknown };
    const { replyLanguage: legacyReplyRaw, ...uiRest } = rawUi;
    const legacyReply = normalizeReplyLanguage(legacyReplyRaw);
    const ui = { ...defaultUi(), ...uiRest };
    const rw = Number(ui.rightWidth);
    const rightCap =
      typeof window !== 'undefined' && window.innerWidth > 0
        ? Math.max(320, Math.floor(window.innerWidth / 2))
        : 2000;
    ui.rightWidth =
      Number.isFinite(rw) && rw >= 320 && rw <= rightCap ? rw : 480;
    const lw = Number(ui.leftWidth);
    const leftCap =
      typeof window !== 'undefined' && window.innerWidth > 0
        ? Math.max(180, Math.floor(window.innerWidth / 2))
        : 2000;
    ui.leftWidth = Number.isFinite(lw) ? Math.min(Math.max(lw, 180), leftCap) : 260;
    ui.leftVisible = ui.leftVisible !== false;
    ui.rightVisible = ui.rightVisible !== false;
    ui.editorVisible = ui.editorVisible !== false;
    ui.editorTheme = normalizeEditorTheme(ui.editorTheme);
    ui.ideTheme = normalizeIdeTheme(ui.ideTheme);
    ui.ideFont = normalizeIdeFont(ui.ideFont);
    ui.ideFontSize = normalizeFontSize(ui.ideFontSize);
    ui.editorFont = normalizeEditorFont(ui.editorFont);
    ui.editorFontSize = normalizeFontSize(ui.editorFontSize);
    ui.chatFont = normalizeUiFont(ui.chatFont);
    ui.chatFontSize = normalizeFontSize(ui.chatFontSize);
    ui.treeFont = normalizeUiFont(ui.treeFont);
    ui.treeFontSize = normalizeFontSize(ui.treeFontSize);
    ui.projectSearchEnabled = ui.projectSearchEnabled !== false;
    ui.jumpNavHidden = ui.jumpNavHidden === true;
    ui.editorTabsNoScroll = ui.editorTabsNoScroll === true;
    ui.indentType = normalizeIndentType(ui.indentType);
    ui.tabSize = normalizeTabSize(ui.tabSize);
    ui.liveTemplates = normalizeLiveTemplates(ui.liveTemplates);
    ui.lsp = normalizeLspSettings(ui.lsp);
    ui.diffViewMode = normalizeDiffViewMode(ui.diffViewMode);
    ui.folderViewMode = normalizeFolderViewMode(ui.folderViewMode);
    ui.locale = normalizeLocale(ui.locale, getDefaultLocale());
    if (Array.isArray(ui.openTabs)) {
      ui.openTabs = ui.openTabs.filter(
        (p) =>
          typeof p === 'string' &&
          !p.startsWith(DB_TAB_PREFIX) &&
          !p.startsWith(DB_DDL_PREFIX) &&
          !isCommitDiffTab(p) &&
          !isCommitSearchTab(p) &&
          !isReferencesTab(p) &&
          !isFolderSearchTab(p),
      );
    }
    if (
      typeof ui.activeTab === 'string' &&
      (ui.activeTab.startsWith(DB_TAB_PREFIX) ||
        ui.activeTab.startsWith(DB_DDL_PREFIX) ||
        isCommitDiffTab(ui.activeTab) ||
        isCommitSearchTab(ui.activeTab) ||
        isReferencesTab(ui.activeTab) ||
        isFolderSearchTab(ui.activeTab))
    ) {
      const tabs = Array.isArray(ui.openTabs) ? ui.openTabs : [];
      const last = tabs[tabs.length - 1];
      ui.activeTab = typeof last === 'string' ? last : null;
    }
    ui.split = normalizeEditorSplit(ui.split);
    ui.focusedPane = ui.split ? normalizeFocusedPane(ui.focusedPane) : 'main';
    ui.splitRatio = normalizeSplitRatio(ui.splitRatio);
    const models = (parsed.models ?? [])
      .map((m) => normalizeImportedModel(m, legacyReply))
      .filter((m): m is LlmModel => m != null);
    const ensured = ensureIcoderInModels(models, parsed.activeModelId ?? null);
    const desktop = isDesktop();
    let chatMode: ChatMode = normalizeChatMode(parsed.chatMode, defaultChatMode());
    let generalDefaultMigrated = parsed.generalDefaultMigrated === true;
    if (desktop && !generalDefaultMigrated) {
      if (chatMode === 'agent') chatMode = 'general';
      generalDefaultMigrated = true;
    }
    ui.terminalVisible = desktop && ui.terminalVisible === true;
    ui.terminalHeight = normalizeTerminalHeight(ui.terminalHeight);
    return finishPersist({
      version: 1,
      ui,
      models: ensured.models,
      activeModelId: ensured.activeModelId,
      chatMode,
      ...(generalDefaultMigrated ? { generalDefaultMigrated: true } : {}),
      webSearch: normalizeWebSearchSettings(parsed.webSearch, desktop),
      sequentialAgentMode: normalizeSequentialAgentMode(parsed.sequentialAgentMode),
      chatHistoryLimit: normalizeChatHistoryLimit(parsed.chatHistoryLimit),
      skillFolders: normalizeSkillFolders(parsed.skillFolders),
    });
  } catch (e) {
    console.error('Failed to load settings:', e);
    return finishPersist(defaultPersist());
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let persistSuspended = false;

/** Pause writes while login/logout wipes storage, so in-memory state is not saved back. */
export function setPersistSuspended(on: boolean): void {
  persistSuspended = on;
  if (on && saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
}

export function savePersist(state: ProjectPersist): void {
  if (persistSuspended) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      storageSet(SETTINGS_KEY, JSON.stringify(state));
    } catch (e) {
      if (e instanceof DOMException && e.name === 'QuotaExceededError') {
        window.dispatchEvent(new CustomEvent('ai-coder:quota', { detail: 'Не удалось сохранить настройки: квота storage' }));
      }
    }
  }, 250);
}

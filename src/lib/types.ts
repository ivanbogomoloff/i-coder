import type { AppLocale } from './i18n/types';
import type { LiveTemplateChange } from './editor/live-templates';
import { enabled, getDefaultLocale } from './product/features';
import type { WebSearchSettings } from './web-search/types';
import type { LspSettings } from './lsp/settings';
import { isDesktop } from './platform/detect';
import type { EditorThemeId } from './editor/themes';
import type {
  EditorFontId,
  FontSizeId,
  IdeFontId,
  IdeThemeId,
  UiFontId,
} from './appearance';

export type { EditorThemeId, EditorFontId, FontSizeId, IdeFontId, IdeThemeId, UiFontId };

export type IcoderTariff = 'lite' | 'pro';

export type ProviderDef = {
  label: string;
  baseURL: string;
  /** Settings can load /models catalog */
  hasModelCatalog: boolean;
  /** New BYOK models get DEFAULT_PROXY_URL */
  useDefaultProxy: boolean;
  /** Russian system prompts */
  ruPrompts: boolean;
  /** X-Session-ID (i-coder sticky session) */
  needsSessionId: boolean;
  /** Built-in i-coder gateway (not in BYOK picker; empty model; tariff header) */
  icoderFamily: boolean;
  /** Value of X-ICoder-Tariff when icoderFamily */
  icoderTariff?: IcoderTariff;
};

const ICODER_BASE_URL = 'https://llm.i-coder.internal/v1';

export const PROVIDERS = {
  openai: {
    label: 'Протокол openai',
    baseURL: 'https://api.openai.com/v1',
    hasModelCatalog: true,
    useDefaultProxy: false,
    ruPrompts: false,
    needsSessionId: false,
    icoderFamily: false,
  },
  ollama: {
    label: 'Локальный Ollama',
    baseURL: 'http://localhost:11434/v1',
    hasModelCatalog: true,
    useDefaultProxy: false,
    ruPrompts: false,
    needsSessionId: false,
    icoderFamily: false,
  },
  llamacpp: {
    label: 'Локальный llama.cpp',
    baseURL: 'http://localhost:8080/v1',
    hasModelCatalog: true,
    useDefaultProxy: false,
    ruPrompts: false,
    needsSessionId: false,
    icoderFamily: false,
  },
  anthropic: {
    label: 'Anthropic API',
    baseURL: 'https://api.anthropic.com/v1',
    hasModelCatalog: true,
    useDefaultProxy: false,
    ruPrompts: false,
    needsSessionId: false,
    icoderFamily: false,
  },
  gemini: {
    label: 'Gemini API',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    hasModelCatalog: true,
    useDefaultProxy: false,
    ruPrompts: false,
    needsSessionId: false,
    icoderFamily: false,
  },
  codex: {
    label: 'Codex (ChatGPT)',
    baseURL: 'http://127.0.0.1:10531/v1',
    hasModelCatalog: true,
    useDefaultProxy: false,
    ruPrompts: false,
    needsSessionId: false,
    icoderFamily: false,
  },
  icoder_lite: {
    label: 'Токены Lite',
    baseURL: ICODER_BASE_URL,
    hasModelCatalog: false,
    useDefaultProxy: true,
    ruPrompts: true,
    needsSessionId: true,
    icoderFamily: true,
    icoderTariff: 'lite',
  },
  icoder_pro: {
    label: 'Токены Pro',
    baseURL: ICODER_BASE_URL,
    hasModelCatalog: false,
    useDefaultProxy: true,
    ruPrompts: true,
    needsSessionId: true,
    icoderFamily: true,
    icoderTariff: 'pro',
  },
} as const satisfies Record<string, ProviderDef>;

export type ProviderId = keyof typeof PROVIDERS;

export function providerDef(id: ProviderId): ProviderDef {
  return PROVIDERS[id];
}

export function isProviderId(v: unknown): v is ProviderId {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(PROVIDERS, v);
}

export interface LlmModel {
  id: string;
  name: string;
  provider: ProviderId;
  baseURL: string;
  modelId: string;
  apiKey: string;
  /** CORS proxy URL; empty = direct fetch (typical for local Ollama). */
  proxyUrl: string;
  /** Codex auth.json path. Empty uses $CODEX_HOME/auth.json, then ~/.codex/auth.json. */
  oauthFile?: string;
  /** Max context tokens; empty/unset → provider default (128k / Pro 256k) */
  contextWindow?: number | null;
  /** Extra HTTP headers for OpenAI-compatible requests (`{api_key}` → apiKey). */
  headers?: Record<string, string>;
  /** Extra JSON body fields merged into chat/completions (not model/messages/stream). */
  payload?: Record<string, unknown>;
  /** @deprecated Legacy Yandex folder id; kept for persist read compatibility. */
  folderId?: string;
  /** Agent loop step budget. Built-in i-coder models ignore this and use 50. */
  agentStepLimit?: number;
  /** Retries when a reply has no action tags and no `<done />`. Built-ins use 2. */
  nudgeLimit?: number;
  /** This BYOK model accepts images in the chat request. */
  imageSupport?: boolean;
  /** BYOK model offered for project code-index embedding (project settings). */
  embedding?: boolean;
  /** BYOK model offered for project code-index reranking (project settings). */
  reranker?: boolean;
  /** Inline autocomplete uses Qwen FIM tokens instead of a chat scaffold. */
  fimSupport?: boolean;
  /**
   * How this BYOK model edits files. Empty means SEARCH/REPLACE.
   * Snapshotted onto a chat session when the session is created.
   */
  fileEditMode?: FileEditMode;
  /** Reply language for this model. Missing uses the build default. */
  replyLanguage?: ReplyLanguage;
  /** Minimum gap before the next request to this BYOK model. 0 — no extra pause. */
  requestPauseSeconds?: number;
  /** Retries after 429, 5xx, or a network failure. 0 — no retries. */
  retryAttempts?: number;
  /** Added to the pause on each retry. Delay = pause + backoff × attempt. */
  retryBackoffSeconds?: number;
  /** Terminal and fetch restrictions. Missing or all flags off — the loop does not check. */
  security?: ModelSecurity;
}

/** Per-model terminal and URL restrictions. Flags default to off. */
export interface ModelSecurity {
  /** Refuse `run_command` paths that leave the project root. */
  confineToProject?: boolean;
  /** Refuse `run_command` paths that match `denyPathGlobs`. */
  denyPaths?: boolean;
  /** One glob per line. A plain path covers that path and everything inside it. */
  denyPathGlobs?: string;
  /** Refuse `run_command` programs listed in `denyProgramsList`. */
  denyPrograms?: boolean;
  /** One program name per line (`ssh` also matches `/bin/ssh`). */
  denyProgramsList?: string;
  /** Refuse listed URLs in `run_command` and `fetch_page_text`. */
  denyUrls?: boolean;
  /** One URL or glob per line. */
  denyUrlGlobs?: string;
}

/** File-edit protocol for a BYOK model and for a chat session. */
export type FileEditMode = 'search-replace' | 'line-patches';

export type MentionKind = 'file' | 'diff' | 'compare' | 'conflict' | 'terminal' | 'http' | 'plan';

export type UserMessagePart =
  | { type: 'text'; text: string }
  | {
      type: 'mention';
      path: string;
      startLine?: number;
      endLine?: number;
      kind?: MentionKind;
      /** Левый oid diff. Пустая строка — файла слева не было. */
      base?: string;
      /** Правый oid diff или `work`. */
      head?: string;
      /** Id вкладки diff, если бейдж снят с неё. */
      diffId?: string;
      /** Выделенный текст. Для kind `terminal` — из терминала, для kind `http` — из ответа HTTP, для kind `plan` — снимок, если строки плана не найти. */
      text?: string;
    }
  | { type: 'image'; url: string };

export type ContextItemStatus = 'ok' | 'truncated' | 'sample' | 'ignored';

export type ContextItem = {
  path: string;
  kind: 'file' | 'directory' | 'tree' | 'diff' | 'compare' | 'conflict' | 'terminal' | 'http' | 'plan';
  status?: ContextItemStatus;
  note?: string;
};

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool' | 'error';
  content: string;
  /** Short UI label; when set, chat shows this instead of content (LLM still gets content). */
  displayContent?: string;
  toolName?: string;
  /** Project-relative path of a file tool result. Used to list files changed in the terminal session. */
  toolPath?: string;
  toolCallId?: string;
  /** True when assistant ended with <done /> — final user-facing reply. */
  final?: boolean;
  /** Assistant turn produced in Plan mode — plan markdown lives in PlanPanel, hide text in chat. */
  planReply?: boolean;
  /** Archive id for «Посмотреть план» after the plan tab was cancelled. */
  planId?: string;
  /** Paths of retrieved code-index outlines shown under the user bubble. */
  indexPaths?: string[];
  /** HTTP status for role=error (e.g. 402). */
  errorStatus?: number;
  /** Backend/provider trace id shown as «Код ошибки». */
  errorTraceId?: string;
  /** Provider error code, e.g. personal_data_detected. */
  errorCode?: string;
  /** CTA in error bubble (login paywall or pay link). */
  errorAction?: 'login' | 'pay';
  /**
   * Client-side interruption (network drop, unexpected throw) with no HTTP status.
   * The chat bubble stays in history and offers «Повторить».
   */
  errorRetryable?: boolean;
  /**
   * Run stopped on the step budget, a no-action streak, or unparseable replies.
   * The preceding unfinished turn stays visible as activity.
   */
  stepLimit?: boolean;
  /** Structured user content for UI (mentions as badges). */
  parts?: UserMessagePart[];
  /**
   * `inline` — image parts go to the selected model.
   * `caption` — a vision model already described them; the main model gets text only.
   */
  imageDelivery?: 'inline' | 'caption';
  /** Raw vision-model description shown in a collapsed block. The main model gets the wrapped content. */
  imageCaption?: string;
  /** Snapshot of context sent with this user message (for UI). */
  contextItems?: ContextItem[];
  /** Agent run whose file snapshots can be rolled back from this message. Bodies stay in memory. */
  agentTurnId?: string;
  /** Wall time of this model step, from the first phase until the answer is stored. */
  durationMs?: number;
  /** Provider completion tokens for this step, including hidden reasoning. */
  completionTokens?: number;
  createdAt: number;
}

/** One billed model call. `billableTokens` is set for i-coder, after the cache discount. */
export type LlmCallUsage = {
  promptTokens: number;
  completionTokens: number;
  precachedTokens: number;
  reasoningTokens: number;
  billableTokens?: number;
};

/** Tokens actually spent across every model call of one chat. */
export type SessionTokenUsage = {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  precachedTokens: number;
  reasoningTokens: number;
  billableTokens: number;
  /** True when at least one call reported an i-coder debit. */
  hasBilling: boolean;
};

/**
 * `general` is desktop-only: the default agent. It switches into code (`agent`),
 * terminal, or browser for one run and does not change the selector.
 * `terminal` is desktop-only: agent loop plus `<run_command>` in the agent PTY, and read/create/edit file tags. No delete or rename.
 */
export type ChatMode = 'general' | 'agent' | 'plan' | 'ask' | 'terminal' | 'browser';

/** Sampling preset for one chat request. Overrides stay inside the selected preset. */
export type ModelRequestPresetId = 'low' | 'medium' | 'high';

export type ModelRequestPresetValues = {
  thinking: boolean;
  temperature: number;
};

export type ModelRequestSettings = {
  preset: ModelRequestPresetId;
  presets: Record<ModelRequestPresetId, ModelRequestPresetValues>;
};

export type PlanStatus = 'drafting' | 'ready' | 'executing' | 'completed';

/** Checkbox mark: [ ] pending, [/] in_progress, [x] completed. */
export type PlanTaskProgress = 'pending' | 'in_progress' | 'completed';

export type PersistedPlanTask = {
  id: string;
  action: string;
  filePath: string;
  description: string;
  completed: boolean;
  progress: PlanTaskProgress;
};

export type PlanQuestion = {
  id: string;
  prompt: string;
  options: string[];
};

export type PersistedPlan = {
  /** Stable archive id; set when the plan first becomes ready. */
  id?: string;
  markdown: string;
  tasks: PersistedPlanTask[];
  status: PlanStatus;
  /** Unanswered clarifying questions. The plan stays drafting until they are answered. */
  questions?: PlanQuestion[];
};

export type EditorPaneId = 'main' | 'split';

/** Right editor group when the center is split once. */
export type EditorSplit = {
  tabs: string[];
  active: string | null;
};

export interface UiState {
  leftWidth: number;
  rightWidth: number;
  leftVisible: boolean;
  rightVisible: boolean;
  /** When false, the editor column is a rail on the file tree's right edge. */
  editorVisible: boolean;
  /** Left (primary) editor group tabs. */
  openTabs: string[];
  /** Active tab in the left group. */
  activeTab: string | null;
  /** Right group; null when not split. Max one split. */
  split: EditorSplit | null;
  focusedPane: EditorPaneId;
  /** Fraction of center width for the left pane (0.2–0.8). */
  splitRatio: number;
  editorTheme: EditorThemeId;
  ideTheme: IdeThemeId;
  ideFont: IdeFontId;
  ideFontSize: FontSizeId;
  editorFont: EditorFontId;
  editorFontSize: FontSizeId;
  chatFont: UiFontId;
  chatFontSize: FontSizeId;
  treeFont: UiFontId;
  treeFontSize: FontSizeId;
  /** When false, hide project search UI and skip indexing. */
  projectSearchEnabled: boolean;
  /** When true, hide jump-history buttons even after a jump. Mouse buttons still work. */
  jumpNavHidden: boolean;
  /** When true, editor tabs wrap to the next row instead of horizontal scroll. */
  editorTabsNoScroll: boolean;
  /** Spaces or a tab character for one indent level. */
  indentType: 'spaces' | 'tabs';
  /** Columns per tab. For spaces, this is also the width of one indent level (1–8). */
  tabSize: number;
  /** User edits of live templates. Built-in abbreviations stay in code. */
  liveTemplates: LiveTemplateChange[];
  /** Global LSP connections per language id (`lib/lsp/registry.ts`). Projects pick active languages separately. */
  lsp: LspSettings;
  /** Git diff и сравнение: один столбец с изменениями или две колонки. */
  diffViewMode: DiffViewMode;
  /** Вкладка-обозреватель папки: список или плитки. */
  folderViewMode: FolderViewMode;
  /** Нижняя панель терминала (desktop). */
  terminalVisible: boolean;
  /** Высота нижней панели терминала в пикселях. */
  terminalHeight: number;
  /** UI language. Distinct from a model's reply language. */
  locale: AppLocale;
}

export type ReplyLanguage = 'ru' | 'en';

export type DiffViewMode = 'inline' | 'side-by-side';

export function normalizeDiffViewMode(raw: unknown): DiffViewMode {
  return raw === 'side-by-side' ? 'side-by-side' : 'inline';
}

export type FolderViewMode = 'list' | 'tiles';

export function normalizeFolderViewMode(raw: unknown): FolderViewMode {
  return raw === 'tiles' ? 'tiles' : 'list';
}

export function normalizeReplyLanguage(raw: unknown): ReplyLanguage {
  if (raw === 'en' || raw === 'ru') return raw;
  return getDefaultLocale() === 'ru' ? 'ru' : 'en';
}

export interface ProjectPersist {
  version: 1;
  models: LlmModel[];
  activeModelId: string | null;
  webSearch?: WebSearchSettings;
  /**
   * When true, agent runs in different chat tabs wait for one write lock.
   * Missing or any other value means parallel agents with a per-file edit queue.
   */
  sequentialAgentMode?: boolean;
  /**
   * How many recent chats to keep in the project archive.
   * 0 disables history. Missing storage uses the default of 3.
   */
  chatHistoryLimit?: number;
  /** One skill directory per line. Missing storage uses the default project and home folders. */
  skillFolders?: string;
  /**
   * Desktop only. Set after the old default «Агент» (`agent`) was moved to `general`.
   * A later explicit choice of «Агент (код)» stays `agent`.
   */
  generalDefaultMigrated?: boolean;
  chatMode: ChatMode;
  ui: UiState;
}

/** Stable ids for built-in i-coder models (always present, non-editable). */
export const ICODER_LITE_BUILTIN_ID = 'icoder_lite_builtin';
export const ICODER_PRO_BUILTIN_ID = 'icoder_pro_builtin';

export function isIcoderFamily(provider: ProviderId): boolean {
  return PROVIDERS[provider].icoderFamily;
}

export function icoderTariff(provider: ProviderId): IcoderTariff {
  return providerDef(provider).icoderTariff ?? 'lite';
}

export function providerHasModelCatalog(provider: ProviderId): boolean {
  return PROVIDERS[provider].hasModelCatalog;
}

export function providerNeedsSessionId(provider: ProviderId): boolean {
  return PROVIDERS[provider].needsSessionId;
}

/** BYOK providers that keep custom headers and JSON payload in the model form. */
const PROVIDERS_WITH_EXTRAS = new Set<ProviderId>(['openai', 'llamacpp', 'anthropic', 'gemini', 'codex']);

export function providerSupportsExtras(provider: ProviderId): boolean {
  return PROVIDERS_WITH_EXTRAS.has(provider);
}

export function createIcoderLiteBuiltinModel(): LlmModel {
  const def = PROVIDERS.icoder_lite;
  return {
    id: ICODER_LITE_BUILTIN_ID,
    name: def.label,
    provider: 'icoder_lite',
    baseURL: def.baseURL,
    // Gateway picks the upstream model from X-ICoder-Tariff allowlist.
    modelId: '',
    apiKey: 'icoder',
    proxyUrl: defaultProxyUrlFor('icoder_lite'),
    contextWindow: null,
  };
}

export function createIcoderProBuiltinModel(): LlmModel {
  const def = PROVIDERS.icoder_pro;
  return {
    id: ICODER_PRO_BUILTIN_ID,
    name: def.label,
    provider: 'icoder_pro',
    baseURL: def.baseURL,
    // Gateway picks the upstream model from X-ICoder-Tariff allowlist.
    modelId: '',
    apiKey: 'icoder',
    proxyUrl: defaultProxyUrlFor('icoder_pro'),
    contextWindow: null,
  };
}

export function isIcoderBuiltin(m: Pick<LlmModel, 'id' | 'provider'>): boolean {
  return (
    m.id === ICODER_LITE_BUILTIN_ID ||
    m.id === ICODER_PRO_BUILTIN_ID ||
    isIcoderFamily(m.provider)
  );
}

/** Drop empty security so a model with every flag off stays unset. */
export function normalizeModelSecurity(raw: unknown): ModelSecurity | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Record<string, unknown>;
  const next: ModelSecurity = {};
  if (s.confineToProject === true) next.confineToProject = true;
  if (s.denyPaths === true) next.denyPaths = true;
  if (typeof s.denyPathGlobs === 'string' && s.denyPathGlobs.length > 0) next.denyPathGlobs = s.denyPathGlobs;
  if (s.denyPrograms === true) next.denyPrograms = true;
  if (typeof s.denyProgramsList === 'string' && s.denyProgramsList.length > 0) {
    next.denyProgramsList = s.denyProgramsList;
  }
  if (s.denyUrls === true) next.denyUrls = true;
  if (typeof s.denyUrlGlobs === 'string' && s.denyUrlGlobs.length > 0) next.denyUrlGlobs = s.denyUrlGlobs;
  return Object.keys(next).length > 0 ? next : undefined;
}

/** How many security checkboxes are on. */
export function modelSecurityBadgeCount(security: ModelSecurity | undefined): number {
  if (!security) return 0;
  let count = 0;
  if (security.confineToProject) count += 1;
  if (security.denyPaths) count += 1;
  if (security.denyPrograms) count += 1;
  if (security.denyUrls) count += 1;
  return count;
}

function withStoredBuiltinPrefs(fresh: LlmModel, list: LlmModel[]): LlmModel {
  const stored = list.find((model) => model.provider === fresh.provider);
  if (!stored) return fresh;
  const next = { ...fresh };
  if (stored.replyLanguage === 'en' || stored.replyLanguage === 'ru') {
    next.replyLanguage = stored.replyLanguage;
  }
  const security = normalizeModelSecurity(stored.security);
  if (security) next.security = security;
  return next;
}

/** Reply language of a model. A missing value uses the build default. */
export function modelReplyLanguage(
  model: Pick<LlmModel, 'id' | 'provider' | 'replyLanguage'> | null | undefined,
): ReplyLanguage {
  return normalizeReplyLanguage(model?.replyLanguage);
}

/**
 * Product build: keep exactly two built-in i-coder models at the front.
 * Otherwise strip them so Lite/Pro stay out of the selector.
 */
export function ensureIcoderInModels(
  list: LlmModel[],
  activeModelId: string | null = null,
): { models: LlmModel[]; activeModelId: string | null } {
  const rest = list.filter((m) => !isIcoderFamily(m.provider));
  if (!enabled('icoderModels')) {
    const nextActive =
      activeModelId != null && rest.some((m) => m.id === activeModelId)
        ? activeModelId
        : (rest[0]?.id ?? null);
    return { models: rest, activeModelId: nextActive };
  }
  const hadIcoderActive =
    activeModelId != null &&
    list.some((m) => m.id === activeModelId && isIcoderFamily(m.provider));
  const wasPro =
    activeModelId != null &&
    list.some(
      (m) =>
        m.id === activeModelId &&
        (m.provider === 'icoder_pro' || m.id === ICODER_PRO_BUILTIN_ID),
    );
  const models = [
    withStoredBuiltinPrefs(createIcoderLiteBuiltinModel(), list),
    withStoredBuiltinPrefs(createIcoderProBuiltinModel(), list),
    ...rest,
  ];
  let nextActive = activeModelId;
  if (hadIcoderActive) {
    nextActive = wasPro ? ICODER_PRO_BUILTIN_ID : ICODER_LITE_BUILTIN_ID;
  } else if (nextActive == null || !models.some((m) => m.id === nextActive)) {
    nextActive = ICODER_LITE_BUILTIN_ID;
  }
  return { models, activeModelId: nextActive };
}

/** Backend /api base (auth, usage). Vite :5173 and the desktop shell → local proxy unless VITE_API_BASE is set. */
export function apiBase(): string {
  const configured = import.meta.env.VITE_API_BASE?.trim();
  if (configured) return configured.replace(/\/$/, '');
  if (isDesktop()) return 'http://localhost:8787';
  if (typeof window === 'undefined') return 'http://localhost:8787';
  return window.location.port === '5173' ? 'http://localhost:8787' : window.location.origin;
}

/** App CORS proxy (`./proxy`). Vite :5173 and desktop → apiBase/proxy. */
export const DEFAULT_PROXY_URL = `${apiBase()}/proxy`;

export function defaultProxyUrlFor(provider: ProviderId): string {
  return PROVIDERS[provider].useDefaultProxy ? DEFAULT_PROXY_URL : '';
}

/** Russian system prompts for RU-hosted providers. */
export function isRuLlmProvider(provider: ProviderId): boolean {
  return PROVIDERS[provider].ruPrompts;
}

export function isCodexProvider(provider: ProviderId): boolean {
  return provider === 'codex';
}

/** Placeholder key for local Codex proxy: the CLI does not require a real API key. */
export const CODEX_PLACEHOLDER_API_KEY = 'openai-oauth';

export function resolveByokApiKey(model: Pick<LlmModel, 'provider' | 'apiKey'>): string {
  if (isIcoderFamily(model.provider)) return model.apiKey.trim() || 'icoder';
  if (isCodexProvider(model.provider)) return model.apiKey.trim() || CODEX_PLACEHOLDER_API_KEY;
  return model.apiKey;
}

export function createId(): string {
  return crypto.randomUUID();
}

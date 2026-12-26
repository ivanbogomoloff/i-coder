import { getDefaultLocale } from '../../../lib/product/features';
import { modelSecurityBadgeCount, type LlmModel, type ProviderId } from '../../../lib/types';

export type ModelFormTab = 'main' | 'capabilities' | 'network' | 'security';

export type LocalGuideKind = 'ollama' | 'llamacpp' | 'codex';

export type HintPart = {
  text: string;
  code?: boolean;
};

export type ProviderFormMeta = {
  baseUrlPlaceholder: string;
  baseUrlHint: string;
  modelPlaceholder: string;
  apiKeyHint: HintPart[];
  apiKeyOptional: boolean;
  /** Embedding, reranker and FIM toggles. Native Anthropic and Gemini chats do not use them. */
  supportsRoles: boolean;
  localGuide: LocalGuideKind | null;
};

/** `label` values are i18n keys. Translate them at render time. */
export const MODEL_FORM_TABS: { id: ModelFormTab; label: string }[] = [
  { id: 'main', label: 'settings.models.tab.main' },
  { id: 'capabilities', label: 'settings.models.tab.capabilities' },
  { id: 'network', label: 'settings.models.tab.network' },
  { id: 'security', label: 'settings.models.tab.security' },
];

export const BUILTIN_MODEL_FORM_TABS: { id: 'main' | 'security'; label: string }[] = [
  { id: 'main', label: 'settings.models.tab.main' },
  { id: 'security', label: 'settings.models.tab.security' },
];

type ByokProviderId = 'openai' | 'ollama' | 'llamacpp' | 'anthropic' | 'gemini' | 'codex';

export const PROVIDER_FORM_META: Record<ByokProviderId, ProviderFormMeta> = {
  openai: {
    baseUrlPlaceholder: 'https://api.openai.com/v1',
    baseUrlHint: 'settings.models.openai.baseUrlHint',
    modelPlaceholder: 'gpt-4o',
    apiKeyHint: [
      { text: 'settings.models.openai.apiKey.before' },
      { text: '{api_key}', code: true },
      { text: 'settings.models.openai.apiKey.after' },
    ],
    apiKeyOptional: false,
    supportsRoles: true,
    localGuide: null,
  },
  ollama: {
    baseUrlPlaceholder: 'http://localhost:11434/v1',
    baseUrlHint: 'settings.models.ollama.baseUrlHint',
    modelPlaceholder: 'llama3.2',
    apiKeyHint: [{ text: 'settings.models.ollama.apiKey' }],
    apiKeyOptional: false,
    supportsRoles: true,
    localGuide: 'ollama',
  },
  llamacpp: {
    baseUrlPlaceholder: 'http://localhost:8080/v1',
    baseUrlHint: 'settings.models.llamacpp.baseUrlHint',
    modelPlaceholder: 'model.gguf',
    apiKeyHint: [
      { text: 'settings.models.llamacpp.apiKey.before' },
      { text: '--api-key', code: true },
      { text: 'settings.models.llamacpp.apiKey.after' },
    ],
    apiKeyOptional: true,
    supportsRoles: true,
    localGuide: 'llamacpp',
  },
  anthropic: {
    baseUrlPlaceholder: 'https://api.anthropic.com/v1',
    baseUrlHint: 'settings.models.anthropic.baseUrlHint',
    modelPlaceholder: 'claude-sonnet-4-5',
    apiKeyHint: [
      { text: 'settings.models.anthropic.apiKey.before' },
      { text: 'x-api-key', code: true },
      { text: 'settings.models.anthropic.apiKey.after' },
    ],
    apiKeyOptional: false,
    supportsRoles: false,
    localGuide: null,
  },
  gemini: {
    baseUrlPlaceholder: 'https://generativelanguage.googleapis.com/v1beta',
    baseUrlHint: 'settings.models.gemini.baseUrlHint',
    modelPlaceholder: 'gemini-2.5-flash',
    apiKeyHint: [
      { text: 'settings.models.gemini.apiKey.before' },
      { text: 'x-goog-api-key', code: true },
      { text: 'settings.models.gemini.apiKey.after' },
    ],
    apiKeyOptional: false,
    supportsRoles: false,
    localGuide: null,
  },
  codex: {
    baseUrlPlaceholder: 'http://127.0.0.1:10531/v1',
    baseUrlHint: 'settings.models.codex.baseUrlHint',
    modelPlaceholder: 'gpt-5.4',
    apiKeyHint: [{ text: 'settings.models.codex.apiKey' }],
    apiKeyOptional: true,
    supportsRoles: true,
    localGuide: 'codex',
  },
};

export function providerFormMeta(provider: ProviderId): ProviderFormMeta {
  if (provider === 'icoder_lite' || provider === 'icoder_pro') return PROVIDER_FORM_META.openai;
  return PROVIDER_FORM_META[provider];
}

export function hintText(parts: HintPart[]): string {
  return parts.map((part) => part.text).join('');
}

type BadgeModel = Pick<
  LlmModel,
  | 'imageSupport'
  | 'embedding'
  | 'reranker'
  | 'fimSupport'
  | 'fileEditMode'
  | 'contextWindow'
  | 'agentStepLimit'
  | 'nudgeLimit'
  | 'replyLanguage'
  | 'proxyUrl'
  | 'headers'
  | 'payload'
  | 'requestPauseSeconds'
  | 'retryAttempts'
  | 'retryBackoffSeconds'
  | 'security'
>;

/** How many non-default capability flags the «Параметры и агент» tab should badge. */
export function capabilitiesBadgeCount(model: BadgeModel): number {
  let count = 0;
  if (model.imageSupport) count += 1;
  if (model.embedding) count += 1;
  if (model.reranker) count += 1;
  if (model.fimSupport) count += 1;
  if (model.fileEditMode === 'line-patches') count += 1;
  if (model.contextWindow != null && Number.isFinite(model.contextWindow) && model.contextWindow > 0) {
    count += 1;
  }
  if (model.agentStepLimit != null && model.agentStepLimit !== 12) count += 1;
  if (model.nudgeLimit != null && model.nudgeLimit !== 2) count += 1;
  return count;
}

/** Non-default reply language on the «Основное» tab. */
export function mainBadgeCount(model: Pick<LlmModel, 'replyLanguage'>): number {
  if (
    (model.replyLanguage === 'en' || model.replyLanguage === 'ru') &&
    model.replyLanguage !== getDefaultLocale()
  ) {
    return 1;
  }
  return 0;
}

/** How many network overrides the «Сеть и HTTP» tab should badge. */
export function networkBadgeCount(
  model: Pick<
    LlmModel,
    'proxyUrl' | 'headers' | 'payload' | 'requestPauseSeconds' | 'retryAttempts' | 'retryBackoffSeconds'
  >,
): number {
  let count = 0;
  if (model.proxyUrl.trim()) count += 1;
  if (model.headers && Object.keys(model.headers).length > 0) count += 1;
  if (model.payload && Object.keys(model.payload).length > 0) count += 1;
  if ((model.requestPauseSeconds ?? 0) > 0 || (model.retryAttempts ?? 0) > 0 || (model.retryBackoffSeconds ?? 0) > 0) {
    count += 1;
  }
  return count;
}

export function modelFormTabBadge(tab: ModelFormTab, model: BadgeModel): number {
  if (tab === 'main') return mainBadgeCount(model);
  if (tab === 'capabilities') return capabilitiesBadgeCount(model);
  if (tab === 'network') return networkBadgeCount(model);
  if (tab === 'security') return modelSecurityBadgeCount(model.security);
  return 0;
}

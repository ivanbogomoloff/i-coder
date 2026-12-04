import { tr } from '../i18n';

/** One hit returned to the model and to a future search-provider UI. */
export type WebSearchHit = {
  title: string;
  url: string;
  snippet: string;
};

/** Runtime contract. The built-in Google search and custom providers both implement it. */
export interface WebSearchProvider {
  readonly id: string;
  readonly label: string;
  search(query: string, signal?: AbortSignal): Promise<WebSearchHit[]>;
}

/** Persisted custom provider. The settings form that edits this list comes later. */
export type WebSearchProviderConfig = {
  id: string;
  label: string;
  kind: 'http_json';
  /** URL. `{query}` is replaced with the encoded query (GET). Otherwise POST `{ query }`. */
  endpoint: string;
  apiKey?: string;
  headers?: Record<string, string>;
  enabled: boolean;
};

/** Engine used by the built-in hidden-webview provider. */
export type BuiltinSearchEngine = 'google' | 'yandex' | 'duckduckgo';

export type WebSearchSettings = {
  /** Master switch «Веб поиск включен». */
  enabled: boolean;
  /** True after the user toggles the switch. Absent saves are migrated, not treated as an explicit off. */
  userSet: boolean;
  /** `builtin` or an id from `providers`. */
  activeProviderId: string;
  /** Search engine for the built-in provider. */
  builtinEngine: BuiltinSearchEngine;
  providers: WebSearchProviderConfig[];
};

export const BUILTIN_WEB_SEARCH_ID = 'builtin';

/** Visible name of the built-in provider. Call inside a function or render, not at module init. */
export function builtinWebSearchLabel(): string {
  return tr('settings.webSearch.builtin');
}

export const BUILTIN_SEARCH_ENGINES: { id: BuiltinSearchEngine; label: string }[] = [
  { id: 'google', label: 'Google' },
  { id: 'yandex', label: 'Yandex' },
  { id: 'duckduckgo', label: 'DuckDuckGo' },
];

export function normalizeBuiltinEngine(raw: unknown): BuiltinSearchEngine {
  if (raw === 'yandex' || raw === 'duckduckgo' || raw === 'google') return raw;
  return 'google';
}

/** `desktop` turns search on until the user sets the switch themselves. */
export function defaultWebSearchSettings(desktop = false): WebSearchSettings {
  return {
    enabled: desktop,
    userSet: false,
    activeProviderId: BUILTIN_WEB_SEARCH_ID,
    builtinEngine: 'google',
    providers: [],
  };
}

import { builtinWebSearchProvider } from './builtin';
import { httpJsonWebSearchProvider } from './http-json';
import { BUILTIN_WEB_SEARCH_ID, type WebSearchProvider, type WebSearchSettings } from './types';

/**
 * Active provider for `<web_search>`.
 * A custom id never falls back to the built-in search: a missing or disabled provider is null.
 * `settings.enabled` is checked by the caller so a switched-off search stays a distinct error.
 */
export function resolveActiveProvider(settings: WebSearchSettings): WebSearchProvider | null {
  if (settings.activeProviderId === BUILTIN_WEB_SEARCH_ID) return builtinWebSearchProvider;
  const config = settings.providers.find((item) => item.id === settings.activeProviderId);
  if (!config || !config.enabled || config.kind !== 'http_json') return null;
  return httpJsonWebSearchProvider(config);
}

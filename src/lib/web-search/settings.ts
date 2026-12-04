import {
  BUILTIN_WEB_SEARCH_ID,
  defaultWebSearchSettings,
  normalizeBuiltinEngine,
  type WebSearchProviderConfig,
  type WebSearchSettings,
} from './types';

function headerMap(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const name = key.trim();
    if (!name || typeof value !== 'string') continue;
    headers[name] = value;
  }
  return Object.keys(headers).length ? headers : undefined;
}

function providerConfig(raw: unknown): WebSearchProviderConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const id = typeof row.id === 'string' ? row.id.trim() : '';
  const label = typeof row.label === 'string' ? row.label.trim() : '';
  const endpoint = typeof row.endpoint === 'string' ? row.endpoint.trim() : '';
  if (!id || id === BUILTIN_WEB_SEARCH_ID || !label || !endpoint) return null;
  if (row.kind !== 'http_json') return null;
  if (!/^https?:\/\//i.test(endpoint)) return null;
  const headers = headerMap(row.headers);
  const apiKey = typeof row.apiKey === 'string' && row.apiKey ? row.apiKey : undefined;
  return {
    id,
    label,
    kind: 'http_json',
    endpoint,
    enabled: row.enabled === true,
    ...(apiKey ? { apiKey } : {}),
    ...(headers ? { headers } : {}),
  };
}

/**
 * Drop unknown fields.
 * Without `userSet`, desktop turns search on (the first save wrote `enabled: false` before anyone touched the switch).
 */
export function normalizeWebSearchSettings(raw: unknown, desktop = false): WebSearchSettings {
  const fallback = defaultWebSearchSettings(desktop);
  if (!raw || typeof raw !== 'object') return fallback;
  const row = raw as Record<string, unknown>;
  const providers = Array.isArray(row.providers)
    ? row.providers.map(providerConfig).filter((item): item is WebSearchProviderConfig => item != null)
    : [];
  const activeRaw = typeof row.activeProviderId === 'string' ? row.activeProviderId.trim() : '';
  const activeProviderId = activeRaw || BUILTIN_WEB_SEARCH_ID;
  const userSet = row.userSet === true;
  return {
    enabled: userSet ? row.enabled === true : desktop,
    userSet,
    activeProviderId,
    builtinEngine: normalizeBuiltinEngine(row.builtinEngine),
    providers,
  };
}

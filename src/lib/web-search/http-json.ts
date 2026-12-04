import { httpFetch } from '../platform/http';
import { normalizeWebSearchHits } from './hits';
import type { WebSearchProvider, WebSearchProviderConfig } from './types';

function headersFor(config: WebSearchProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(config.headers ?? {}),
  };
  const hasAuth = Object.keys(headers).some((name) => name.toLowerCase() === 'authorization');
  if (config.apiKey && !hasAuth) headers.Authorization = `Bearer ${config.apiKey}`;
  return headers;
}

/** Custom provider: GET when the endpoint contains `{query}`, otherwise POST `{ query }`. */
export function httpJsonWebSearchProvider(config: WebSearchProviderConfig): WebSearchProvider {
  return {
    id: config.id,
    label: config.label,
    async search(query, signal) {
      const templated = config.endpoint.includes('{query}');
      const endpoint = templated
        ? config.endpoint.replaceAll('{query}', encodeURIComponent(query))
        : config.endpoint;
      const headers = headersFor(config);
      const response = await httpFetch(endpoint, {
        method: templated ? 'GET' : 'POST',
        headers: templated ? headers : { ...headers, 'Content-Type': 'application/json' },
        body: templated ? undefined : JSON.stringify({ query }),
        signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return normalizeWebSearchHits(await response.json());
    },
  };
}

import { get } from 'svelte/store';
import { isDesktop } from '../platform/detect';
import { webSearch } from '../stores/app';
import { resolveActiveProvider, type WebSearchHit } from '../web-search';

function errorText(name: string, error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') throw error;
  const detail = error instanceof Error ? error.message : String(error);
  return `Error (${name}): ${detail}`;
}

function gate(name: string): string | null {
  if (!isDesktop()) return `Error (${name}): доступно только в десктопной версии.`;
  if (!get(webSearch).enabled) return `Error (${name}): веб-поиск выключен в настройках ИИ моделей.`;
  return null;
}

function formatHits(query: string, hits: WebSearchHit[]): string {
  if (!hits.length) return `РЕЗУЛЬТАТ web_search query="${query}":\n\nничего не найдено`;
  const lines = hits.map((hit, index) => {
    const snippet = hit.snippet ? `\n   ${hit.snippet}` : '';
    return `${index + 1}. ${hit.title}\n   ${hit.url}${snippet}`;
  });
  return `РЕЗУЛЬТАТ web_search query="${query}":\n\n${lines.join('\n\n')}`;
}

/** `<web_search>` — active provider, or the built-in Google WebView when that provider is selected. */
export async function runWebSearch(query: string, signal?: AbortSignal): Promise<string> {
  const blocked = gate('web_search');
  if (blocked) return blocked;
  const provider = resolveActiveProvider(get(webSearch));
  if (!provider) return 'Error (web_search): провайдер поиска не найден или выключен.';
  try {
    const hits = await provider.search(query, signal);
    return formatHits(query, hits);
  } catch (error) {
    return errorText('web_search', error);
  }
}

/** `<fetch_page_text>` — reqwest + markdown. Independent of the search provider. */
export async function runFetchPageText(url: string, signal?: AbortSignal): Promise<string> {
  const blocked = gate('fetch_page_text');
  if (blocked) return blocked;
  if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const text = await invoke<string>('agent_fetch_page_text', { url });
    if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    return `РЕЗУЛЬТАТ fetch_page_text url="${url}":\n\n${text}`;
  } catch (error) {
    return errorText('fetch_page_text', error);
  }
}

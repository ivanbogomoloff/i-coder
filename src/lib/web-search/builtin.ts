import { get } from 'svelte/store';
import { isDesktop } from '../platform/detect';
import { webSearch } from '../stores/app';
import { normalizeWebSearchHits } from './hits';
import { BUILTIN_WEB_SEARCH_ID, builtinWebSearchLabel, type WebSearchProvider } from './types';

/** Hidden-webview search for the engine chosen in settings. A custom provider never uses this. */
export const builtinWebSearchProvider: WebSearchProvider = {
  id: BUILTIN_WEB_SEARCH_ID,
  get label() {
    return builtinWebSearchLabel();
  },
  async search(query, signal) {
    if (!isDesktop()) throw new Error('доступно только в десктопной версии');
    if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    const engine = get(webSearch).builtinEngine;
    const { invoke } = await import('@tauri-apps/api/core');
    const raw = await invoke<unknown>('agent_web_search', { query, engine });
    if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    return normalizeWebSearchHits(raw, 6);
  },
};

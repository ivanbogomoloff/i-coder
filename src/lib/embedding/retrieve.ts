import { get } from 'svelte/store';
import type { LlmModel } from '../types';
import { embeddingPrefs } from './prefs';
import { searchCodeIndex } from './service';

/**
 * Code-index context for a chat query. The embedding and reranker models come from the
 * project settings, not from the chat model, so `_chat` is kept only for the call shape.
 */
export async function retrieveCodeIndex(
  query: string,
  _chat: LlmModel,
  onBusy?: (busy: boolean) => void,
) {
  if (get(embeddingPrefs).embedding !== 'yes') return null;
  try {
    return await searchCodeIndex(query, get(embeddingPrefs).reranker === 'yes', onBusy);
  } catch {
    return null;
  }
}

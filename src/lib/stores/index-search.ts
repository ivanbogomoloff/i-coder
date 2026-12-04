import { writable } from 'svelte/store';

/** User message ids whose code-index search is running an embedding or rerank request. */
export const pendingIndexSearch = writable<Record<string, true>>({});

export function setIndexSearchPending(messageId: string, pending: boolean): void {
  pendingIndexSearch.update((state) => {
    if (pending === !!state[messageId]) return state;
    const next = { ...state };
    if (pending) next[messageId] = true;
    else delete next[messageId];
    return next;
  });
}

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

const h = vi.hoisted(() => ({ store: new Map<string, unknown>() }));

vi.mock('../fs/idb', () => ({
  loadHandleValue: vi.fn(async (key: string) => h.store.get(key)),
  saveHandleValue: vi.fn(async (key: string, value: unknown) => {
    h.store.set(key, value);
  }),
}));

import { embeddingPrefs, loadEmbeddingPrefs, saveEmbeddingPrefs } from './prefs';

const PROJECT = 'local:prefs-test';

describe('project embedding prefs: model ids', () => {
  beforeEach(() => {
    h.store.clear();
  });

  it('round-trips the embedding and reranker model ids', async () => {
    await saveEmbeddingPrefs(PROJECT, {
      embedding: 'yes',
      reranker: 'yes',
      dirs: {},
      embeddingModelId: 'icoder_pro_builtin',
      rerankerModelId: 'my-rerank',
    });

    const loaded = await loadEmbeddingPrefs(PROJECT);
    expect(loaded.embeddingModelId).toBe('icoder_pro_builtin');
    expect(loaded.rerankerModelId).toBe('my-rerank');
    expect(get(embeddingPrefs).embeddingModelId).toBe('icoder_pro_builtin');
  });

  it('defaults both ids to null for prefs saved before this change', async () => {
    h.store.set(`embeddingPrefs:${PROJECT}`, { embedding: 'yes', reranker: 'no', dirs: {} });

    const loaded = await loadEmbeddingPrefs(PROJECT);
    expect(loaded.embeddingModelId).toBeNull();
    expect(loaded.rerankerModelId).toBeNull();
    expect(loaded.reranker).toBe('no');
  });

  it('treats empty or non-string ids as unset', async () => {
    h.store.set(`embeddingPrefs:${PROJECT}`, { embedding: 'yes', embeddingModelId: '  ', rerankerModelId: 42 });

    const loaded = await loadEmbeddingPrefs(PROJECT);
    expect(loaded.embeddingModelId).toBeNull();
    expect(loaded.rerankerModelId).toBeNull();
  });
});

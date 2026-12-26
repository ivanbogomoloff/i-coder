import { describe, expect, it } from 'vitest';
import { PROVIDERS, type LlmModel, type ProviderId } from '../../../lib/types';
import {
  MODEL_FORM_TABS,
  PROVIDER_FORM_META,
  capabilitiesBadgeCount,
  hintText,
  mainBadgeCount,
  modelFormTabBadge,
  networkBadgeCount,
  providerFormMeta,
} from './provider-meta';

function model(partial: Partial<LlmModel> = {}): LlmModel {
  return {
    id: 'm1',
    name: 'Моя GPT',
    provider: 'openai',
    baseURL: 'https://api.openai.com/v1',
    modelId: 'gpt-4o',
    apiKey: '',
    proxyUrl: '',
    ...partial,
  };
}

describe('provider form meta', () => {
  it('covers every BYOK provider with the placeholders the form needs', () => {
    const byok = (Object.keys(PROVIDERS) as ProviderId[]).filter((id) => !PROVIDERS[id].icoderFamily);
    expect(byok.sort()).toEqual(Object.keys(PROVIDER_FORM_META).sort());
    for (const id of byok) {
      const meta = providerFormMeta(id);
      expect(meta.baseUrlPlaceholder.length).toBeGreaterThan(0);
      expect(meta.baseUrlHint.length).toBeGreaterThan(0);
      expect(meta.modelPlaceholder.length).toBeGreaterThan(0);
      expect(hintText(meta.apiKeyHint).length).toBeGreaterThan(0);
    }
  });

  it('keeps role toggles off native chats and local guides on local servers', () => {
    expect(providerFormMeta('openai').supportsRoles).toBe(true);
    expect(providerFormMeta('ollama').supportsRoles).toBe(true);
    expect(providerFormMeta('llamacpp').supportsRoles).toBe(true);
    expect(providerFormMeta('anthropic').supportsRoles).toBe(false);
    expect(providerFormMeta('gemini').supportsRoles).toBe(false);
    expect(providerFormMeta('ollama').localGuide).toBe('ollama');
    expect(providerFormMeta('llamacpp').localGuide).toBe('llamacpp');
    expect(providerFormMeta('openai').localGuide).toBeNull();
    expect(providerFormMeta('codex').localGuide).toBe('codex');
    expect(providerFormMeta('codex').supportsRoles).toBe(true);
    expect(providerFormMeta('llamacpp').apiKeyOptional).toBe(true);
    expect(providerFormMeta('codex').apiKeyOptional).toBe(true);
    expect(providerFormMeta('openai').apiKeyOptional).toBe(false);
  });

  it('falls back for built-in i-coder providers', () => {
    expect(providerFormMeta('icoder_lite')).toEqual(PROVIDER_FORM_META.openai);
    expect(providerFormMeta('icoder_pro')).toEqual(PROVIDER_FORM_META.openai);
  });

  it('exposes the four dialog tabs in order', () => {
    expect(MODEL_FORM_TABS.map((tab) => tab.id)).toEqual(['main', 'capabilities', 'network', 'security']);
  });
});

describe('model form tab badges', () => {
  it('counts non-default capability flags and ignores defaults', () => {
    expect(capabilitiesBadgeCount(model())).toBe(0);
    expect(modelFormTabBadge('main', model({ imageSupport: true }))).toBe(0);
    expect(mainBadgeCount(model({ replyLanguage: 'en' }))).toBe(0);
    expect(modelFormTabBadge('main', model({ replyLanguage: 'ru' }))).toBe(1);
    expect(
      capabilitiesBadgeCount(
        model({
          imageSupport: true,
          embedding: true,
          reranker: true,
          fimSupport: true,
          fileEditMode: 'line-patches',
          contextWindow: 32000,
          agentStepLimit: 20,
          nudgeLimit: 0,
          replyLanguage: 'en',
        }),
      ),
    ).toBe(8);
    expect(
      capabilitiesBadgeCount(
        model({
          contextWindow: null,
          agentStepLimit: 12,
          nudgeLimit: 2,
          replyLanguage: 'ru',
          fileEditMode: 'search-replace',
        }),
      ),
    ).toBe(0);
    expect(modelFormTabBadge('main', model({ replyLanguage: 'ru' }))).toBe(1);
  });

  it('counts proxy, headers and payload on the network tab', () => {
    expect(networkBadgeCount(model({ proxyUrl: '   ' }))).toBe(0);
    expect(networkBadgeCount(model({ headers: {}, payload: {} }))).toBe(0);
    expect(networkBadgeCount(model({ requestPauseSeconds: 5 }))).toBe(1);
    expect(networkBadgeCount(model({ retryAttempts: 2, retryBackoffSeconds: 10 }))).toBe(1);
    expect(
      modelFormTabBadge(
        'network',
        model({
          proxyUrl: 'http://localhost:8787/proxy',
          headers: { 'X-Test': '1' },
          payload: { temperature: 0.2 },
        }),
      ),
    ).toBe(3);
    expect(modelFormTabBadge('capabilities', model({ proxyUrl: 'http://localhost:8787/proxy' }))).toBe(0);
  });

  it('counts enabled security checkboxes', () => {
    expect(modelFormTabBadge('security', model())).toBe(0);
    expect(
      modelFormTabBadge(
        'security',
        model({
          security: {
            confineToProject: true,
            denyPaths: true,
            denyPathGlobs: '/etc',
            denyUrls: true,
          },
        }),
      ),
    ).toBe(3);
  });
});

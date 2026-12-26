import { describe, expect, it } from 'vitest';
import {
  PROVIDERS,
  createIcoderLiteBuiltinModel,
  createIcoderProBuiltinModel,
  defaultProxyUrlFor,
  icoderTariff,
  isCodexProvider,
  isIcoderFamily,
  isProviderId,
  isRuLlmProvider,
  providerHasModelCatalog,
  providerNeedsSessionId,
  providerSupportsExtras,
  resolveByokApiKey,
  type ProviderId,
} from './types';

describe('PROVIDERS registry', () => {
  it('exposes openai protocol label', () => {
    expect(PROVIDERS.openai.label).toBe('Протокол openai');
  });

  it('shares one baseURL for both icoder tariffs', () => {
    expect(PROVIDERS.icoder_lite.baseURL).toBe(PROVIDERS.icoder_pro.baseURL);
    expect(PROVIDERS.icoder_lite.baseURL).toBe('https://llm.i-coder.internal/v1');
  });

  it('builtin icoder models use default /proxy', () => {
    const lite = createIcoderLiteBuiltinModel();
    const pro = createIcoderProBuiltinModel();
    expect(lite.proxyUrl).toBe(defaultProxyUrlFor('icoder_lite'));
    expect(pro.proxyUrl).toBe(defaultProxyUrlFor('icoder_pro'));
    expect(lite.proxyUrl).toMatch(/\/proxy$/);
  });

  it('drives helpers from flags only', () => {
    const ids = Object.keys(PROVIDERS) as ProviderId[];
    for (const id of ids) {
      const def = PROVIDERS[id];
      expect(isIcoderFamily(id)).toBe(def.icoderFamily);
      expect(providerHasModelCatalog(id)).toBe(def.hasModelCatalog);
      expect(providerNeedsSessionId(id)).toBe(def.needsSessionId);
      expect(isRuLlmProvider(id)).toBe(def.ruPrompts);
      if (def.useDefaultProxy) {
        expect(defaultProxyUrlFor(id).length).toBeGreaterThan(0);
      } else {
        expect(defaultProxyUrlFor(id)).toBe('');
      }
    }
    expect(providerHasModelCatalog('icoder_lite')).toBe(false);
    expect(providerHasModelCatalog('openai')).toBe(true);
    expect(providerHasModelCatalog('llamacpp')).toBe(true);
    expect(providerHasModelCatalog('anthropic')).toBe(true);
    expect(providerHasModelCatalog('gemini')).toBe(true);
    expect(icoderTariff('icoder_lite')).toBe('lite');
    expect(icoderTariff('icoder_pro')).toBe('pro');
    expect(icoderTariff('openai')).toBe('lite');
  });

  it('registers llamacpp, anthropic and gemini as direct BYOK providers', () => {
    expect(PROVIDERS.llamacpp).toMatchObject({
      label: 'Локальный llama.cpp',
      baseURL: 'http://localhost:8080/v1',
      useDefaultProxy: false,
      hasModelCatalog: true,
    });
    expect(PROVIDERS.anthropic.baseURL).toBe('https://api.anthropic.com/v1');
    expect(PROVIDERS.gemini.baseURL).toBe('https://generativelanguage.googleapis.com/v1beta');
    expect(PROVIDERS.codex).toMatchObject({
      label: 'Codex (ChatGPT)',
      baseURL: 'http://127.0.0.1:10531/v1',
      useDefaultProxy: false,
      hasModelCatalog: true,
    });
    expect(defaultProxyUrlFor('anthropic')).toBe('');
    expect(defaultProxyUrlFor('gemini')).toBe('');
    expect(defaultProxyUrlFor('llamacpp')).toBe('');
    expect(defaultProxyUrlFor('codex')).toBe('');
    expect(isProviderId('anthropic')).toBe(true);
    expect(isProviderId('gemini')).toBe(true);
    expect(isProviderId('llamacpp')).toBe(true);
    expect(isProviderId('codex')).toBe(true);
    expect(isCodexProvider('codex')).toBe(true);
    expect(resolveByokApiKey({ provider: 'codex', apiKey: '' })).toBe('openai-oauth');
    expect(resolveByokApiKey({ provider: 'codex', apiKey: '  ' })).toBe('openai-oauth');
  });

  it('keeps custom headers and payload on openai, llama.cpp, anthropic and gemini', () => {
    expect(providerSupportsExtras('openai')).toBe(true);
    expect(providerSupportsExtras('llamacpp')).toBe(true);
    expect(providerSupportsExtras('anthropic')).toBe(true);
    expect(providerSupportsExtras('gemini')).toBe(true);
    expect(providerSupportsExtras('codex')).toBe(true);
    expect(providerSupportsExtras('ollama')).toBe(false);
    expect(providerSupportsExtras('icoder_lite')).toBe(false);
    expect(providerSupportsExtras('icoder_pro')).toBe(false);
  });
});

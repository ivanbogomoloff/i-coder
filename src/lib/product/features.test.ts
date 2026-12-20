import { get } from 'svelte/store';
import { afterEach, describe, expect, it } from 'vitest';
import { createIcoderLiteBuiltinModel, ensureIcoderInModels, type LlmModel } from '../types';
import { productFeatures } from './features';

const byok: LlmModel = {
  ...createIcoderLiteBuiltinModel(),
  id: 'byok',
  name: 'BYOK',
  provider: 'openai',
  baseURL: 'https://api.openai.com/v1',
  modelId: 'gpt-4o',
  apiKey: 'sk',
};

describe('icoder model gate', () => {
  const initial = get(productFeatures);

  afterEach(() => {
    productFeatures.set(initial);
  });

  it('keeps Lite and Pro when the product feature is on', () => {
    productFeatures.set({ ...initial, icoderModels: true });
    const result = ensureIcoderInModels([byok], null);
    expect(result.models.map((model) => model.provider)).toEqual(['icoder_lite', 'icoder_pro', 'openai']);
    expect(result.activeModelId).toBe('icoder_lite_builtin');
  });

  it('keeps reply language and security on a rebuilt built-in model', () => {
    productFeatures.set({ ...initial, icoderModels: true });
    const lite = {
      ...createIcoderLiteBuiltinModel(),
      replyLanguage: 'en' as const,
      security: { confineToProject: true, denyPrograms: true, denyProgramsList: 'ssh' },
    };
    const result = ensureIcoderInModels([lite, byok], lite.id);
    expect(result.models[0]?.replyLanguage).toBe('en');
    expect(result.models[0]?.security).toEqual({
      confineToProject: true,
      denyPrograms: true,
      denyProgramsList: 'ssh',
    });
    expect(result.models[1]?.security).toBeUndefined();
  });

  it('drops built-in models when the product feature is off', () => {
    productFeatures.set({ ...initial, icoderModels: false });
    const lite = createIcoderLiteBuiltinModel();
    const result = ensureIcoderInModels([lite, byok], lite.id);
    expect(result.models.map((model) => model.id)).toEqual(['byok']);
    expect(result.activeModelId).toBe('byok');
  });
});

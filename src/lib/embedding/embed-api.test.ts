import { describe, expect, it, vi } from 'vitest';
import { isDesktop } from '../platform/detect';
import {
  createIcoderLiteBuiltinModel,
  createIcoderProBuiltinModel,
  type LlmModel,
} from '../types';
import { LLM_APP_TITLE, LLM_APP_TITLE_HEADER } from '../llm/session';
import {
  buildEmbedSpec,
  defaultModelForRole,
  eligibleModelsForRole,
  modelForIndexTag,
  resolveRoleModel,
} from './embed-api';

vi.mock('../platform/detect', () => ({
  isDesktop: vi.fn(() => false),
}));

function byok(patch: Partial<LlmModel>): LlmModel {
  return {
    id: 'custom',
    name: 'Custom',
    provider: 'openai',
    baseURL: 'https://example.test/v1',
    modelId: 'm',
    apiKey: 'k',
    proxyUrl: '',
    ...patch,
  };
}

const lite = createIcoderLiteBuiltinModel();
const pro = createIcoderProBuiltinModel();

describe('defaultModelForRole', () => {
  it('prefers a BYOK model with the checkbox over i-coder balances', () => {
    const embed = byok({ id: 'embed', embedding: true, modelId: 'text-embed' });
    const all = [lite, pro, embed];
    expect(defaultModelForRole('embedding', all, { balanceLite: 100, balancePro: 100 })?.id).toBe('embed');
  });

  it('takes Lite when it has balance, even if Pro has balance too', () => {
    expect(defaultModelForRole('embedding', [lite, pro], { balanceLite: 1, balancePro: 1 })?.id).toBe(lite.id);
  });

  it('takes Pro when Lite has no balance', () => {
    expect(defaultModelForRole('embedding', [lite, pro], { balanceLite: 0, balancePro: 5 })?.id).toBe(pro.id);
  });

  it('returns null without balance and without a checked BYOK model', () => {
    expect(defaultModelForRole('embedding', [lite, pro], { balanceLite: 0, balancePro: 0 })).toBeNull();
    expect(defaultModelForRole('embedding', [lite, pro], null)).toBeNull();
  });

  it('uses the reranker checkbox for the reranker role only', () => {
    const embed = byok({ id: 'embed', embedding: true });
    const rank = byok({ id: 'rank', reranker: true });
    const all = [embed, rank];
    expect(defaultModelForRole('reranker', all, null)?.id).toBe('rank');
    expect(defaultModelForRole('embedding', all, null)?.id).toBe('embed');
  });
});

describe('resolveRoleModel', () => {
  it('returns the saved model over the default', () => {
    const embed = byok({ id: 'embed', embedding: true });
    const usage = { balanceLite: 10, balancePro: 0 };
    expect(resolveRoleModel('embedding', { embeddingModelId: pro.id, rerankerModelId: null }, [lite, pro, embed], usage)?.id).toBe(
      pro.id,
    );
  });

  it('keeps a saved i-coder model even when its balance is zero', () => {
    const usage = { balanceLite: 0, balancePro: 0 };
    expect(resolveRoleModel('embedding', { embeddingModelId: lite.id, rerankerModelId: null }, [lite], usage)?.id).toBe(
      lite.id,
    );
  });

  it('falls back to the default when the saved BYOK model lost its checkbox', () => {
    const plain = byok({ id: 'plain', embedding: false });
    const usage = { balanceLite: 10, balancePro: 0 };
    expect(
      resolveRoleModel('embedding', { embeddingModelId: 'plain', rerankerModelId: null }, [lite, plain], usage)?.id,
    ).toBe(lite.id);
  });

  it('falls back when the saved model is gone', () => {
    const usage = { balanceLite: 0, balancePro: 3 };
    expect(resolveRoleModel('embedding', { embeddingModelId: 'missing', rerankerModelId: null }, [lite, pro], usage)?.id).toBe(
      pro.id,
    );
  });

  it('keeps the reranker and embedding ids separate', () => {
    const rank = byok({ id: 'rank', reranker: true });
    const prefs = { embeddingModelId: null, rerankerModelId: 'rank' };
    expect(resolveRoleModel('reranker', prefs, [rank], null)?.id).toBe('rank');
    expect(resolveRoleModel('embedding', prefs, [rank], null)).toBeNull();
  });
});

describe('eligibleModelsForRole', () => {
  it('lists Lite and Pro regardless of balance, plus checked BYOK models', () => {
    const embed = byok({ id: 'embed', embedding: true });
    const plain = byok({ id: 'plain' });
    const ids = eligibleModelsForRole('embedding', [lite, pro, embed, plain]).map((model) => model.id);
    expect(ids).toEqual([lite.id, pro.id, 'embed']);
  });
});

describe('modelForIndexTag', () => {
  it('maps an i-coder tag to the built-in model of that provider', () => {
    expect(modelForIndexTag('icoder:icoder_pro', [lite, pro])?.id).toBe(pro.id);
  });

  it('maps a BYOK tag to the checked model with the same modelId', () => {
    const embed = byok({ id: 'embed', embedding: true, modelId: 'text-embed' });
    const other = byok({ id: 'other', embedding: false, modelId: 'text-embed' });
    expect(modelForIndexTag('text-embed', [other, embed])?.id).toBe('embed');
  });

  it('returns null for an unknown tag', () => {
    expect(modelForIndexTag('embedding', [lite, pro])).toBeNull();
  });
});

describe('buildEmbedSpec desktop header', () => {
  it('sends X-I-coder-desktop only from the desktop client', () => {
    vi.mocked(isDesktop).mockReturnValue(false);
    expect(buildEmbedSpec(lite, '/embeddings', 'X-ICoder-Embedding').headers['X-I-coder-desktop']).toBeUndefined();
    vi.mocked(isDesktop).mockReturnValue(true);
    expect(buildEmbedSpec(lite, '/embeddings', 'X-ICoder-Embedding').headers['X-I-coder-desktop']).toBe('1');
  });
});

describe('buildEmbedSpec app title', () => {
  it('sends X-Title for i-coder Lite and BYOK', () => {
    expect(buildEmbedSpec(lite, '/embeddings', 'X-ICoder-Embedding').headers[LLM_APP_TITLE_HEADER]).toBe(
      LLM_APP_TITLE,
    );
    expect(buildEmbedSpec(byok({ embedding: true }), '/embeddings', 'X-ICoder-Embedding').headers[LLM_APP_TITLE_HEADER]).toBe(
      LLM_APP_TITLE,
    );
    expect(buildEmbedSpec(pro, '/rerank', 'X-ICoder-Rerank').headers[LLM_APP_TITLE_HEADER]).toBe(LLM_APP_TITLE);
  });
});

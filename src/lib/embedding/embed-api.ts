import { isDesktop } from '../platform/detect';
import { resolveIcoderTokenBalance } from '../llm/icoder-balance';
import { LLM_APP_TITLE, LLM_APP_TITLE_HEADER } from '../llm/session';
import {
  defaultProxyUrlFor,
  ICODER_LITE_BUILTIN_ID,
  ICODER_PRO_BUILTIN_ID,
  icoderTariff,
  isCodexProvider,
  isIcoderFamily,
  resolveByokApiKey,
  type LlmModel,
} from '../types';
import type { AuthUsage } from '../auth/api';
import type { ProjectEmbeddingPrefs } from './prefs';
import type { EmbedSpec } from './wire';

export const EMBEDDING_ROLE = 'X-ICoder-Embedding';
export const RERANK_ROLE = 'X-ICoder-Rerank';

/** The two project-level model roles. Each role has a BYOK checkbox with the same name. */
export type ModelRole = 'embedding' | 'reranker';

type Usage = Pick<AuthUsage, 'balanceLite' | 'balancePro'> | null | undefined;

/** Models offered in the project settings for a role: i-coder Lite/Pro and BYOK models with the checkbox. */
export function isEligibleForRole(model: LlmModel, role: ModelRole): boolean {
  if (isIcoderFamily(model.provider)) return true;
  return model[role] === true;
}

export function eligibleModelsForRole(role: ModelRole, all: LlmModel[]): LlmModel[] {
  return all.filter((model) => isEligibleForRole(model, role));
}

/**
 * Default when nothing is saved yet: a BYOK model with the checkbox, then i-coder Lite
 * with a positive balance, then i-coder Pro with a positive balance, otherwise none.
 */
export function defaultModelForRole(role: ModelRole, all: LlmModel[], usage: Usage): LlmModel | null {
  const byok = all.find((model) => !isIcoderFamily(model.provider) && model[role] === true);
  if (byok) return byok;
  const lite = all.find((model) => model.id === ICODER_LITE_BUILTIN_ID);
  if (lite && (resolveIcoderTokenBalance(lite.provider, usage) ?? 0) > 0) return lite;
  const pro = all.find((model) => model.id === ICODER_PRO_BUILTIN_ID);
  if (pro && (resolveIcoderTokenBalance(pro.provider, usage) ?? 0) > 0) return pro;
  return null;
}

/**
 * Model that serves a role for this project: the saved id while it still exists and is
 * eligible, otherwise the default. Balance does not hide a saved model; it only affects the default.
 */
export function resolveRoleModel(
  role: ModelRole,
  prefs: Pick<ProjectEmbeddingPrefs, 'embeddingModelId' | 'rerankerModelId'>,
  all: LlmModel[],
  usage: Usage,
): LlmModel | null {
  const savedId = role === 'embedding' ? prefs.embeddingModelId : prefs.rerankerModelId;
  if (savedId) {
    const saved = all.find((model) => model.id === savedId);
    if (saved && isEligibleForRole(saved, role)) return saved;
  }
  return defaultModelForRole(role, all, usage);
}

/** Tokens left on the i-coder tariff behind this model; null for BYOK or unknown usage. */
export function modelBalance(model: LlmModel, usage: Usage): number | null {
  return resolveIcoderTokenBalance(model.provider, usage);
}

/**
 * Finds the model an index was built with. The index tag is `icoder:<provider>` for i-coder
 * (see `embedderTag` in service.ts) and the BYOK `modelId` otherwise.
 */
export function modelForIndexTag(tag: string, all: LlmModel[]): LlmModel | null {
  if (tag.startsWith('icoder:')) {
    const provider = tag.slice('icoder:'.length);
    return all.find((model) => isIcoderFamily(model.provider) && model.provider === provider) ?? null;
  }
  return all.find((model) => !isIcoderFamily(model.provider) && model.embedding === true && model.modelId === tag) ?? null;
}

/**
 * Builds the request description for the embedding worker. The worker sends the
 * request (batching, retry, debounce live there). Same URL, auth and proxy rules as
 * the chat path: an empty proxy means a direct call, otherwise the proxy receives
 * `X-Target-URL`.
 */
export function buildEmbedSpec(model: LlmModel, suffix: '/embeddings' | '/rerank', roleHeader: string): EmbedSpec {
  const gateway = isIcoderFamily(model.provider);
  const base = (model.baseURL || '').replace(/\/$/, '');
  const target = `${base}${suffix}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    [LLM_APP_TITLE_HEADER]: LLM_APP_TITLE,
  };
  if (gateway) {
    headers.Authorization = `Bearer ${model.apiKey.trim() || 'icoder'}`;
    headers['X-ICoder-Tariff'] = icoderTariff(model.provider);
    headers[roleHeader] = '1';
  } else if (model.apiKey || isCodexProvider(model.provider)) {
    headers.Authorization = `Bearer ${resolveByokApiKey(model)}`;
  }
  const proxyUrl = (model.proxyUrl ?? '').trim() || defaultProxyUrlFor(model.provider);
  let url = target;
  if (proxyUrl.trim()) {
    url = proxyUrl.replace(/\/$/, '');
    headers['X-Target-URL'] = target;
    if (isDesktop()) headers['X-I-coder-desktop'] = '1';
  }
  return {
    url,
    headers,
    credentials: gateway ? 'include' : 'omit',
    model: gateway ? '' : model.modelId,
    relay: isDesktop(),
  };
}

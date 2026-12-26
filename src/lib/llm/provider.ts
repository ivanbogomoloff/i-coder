import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { get } from 'svelte/store';
import type { ChatMode, LlmModel, ModelRequestSettings } from '../types';
import { PROVIDERS, defaultProxyUrlFor, icoderTariff, isCodexProvider, isIcoderFamily, resolveByokApiKey } from '../types';
import { ensureCodexSession } from './codex-oauth';
import { modelRequest } from '../stores/app';
import { applyStreamBalance } from '../stores/auth';
import {
  isUnexpectedRedirectResponse,
  llmHttpErrorFromRedirect,
  proxyFetch,
} from './client';
import { mergePayloadIntoBodyJson, resolveModelHeaders } from './extra';
import { applyModelRequestToInit } from './model-request';
import { isIcoderApiBase, rememberApiKeyBalance } from './icoder-balance';
import { tapIcoderBalanceStream, type IcoderUsageListener, type StreamPhaseListener } from './icoder-stream';
import { getCachedPrefixTokens, noteIcoderCompletionStatus } from './cached-prefix';
import { fetchWithModelRatePolicy } from './rate-policy';
import { LLM_APP_TITLE, LLM_APP_TITLE_HEADER, llmCacheHeaders } from './session';

async function resolveApiKey(model: LlmModel): Promise<string> {
  return resolveByokApiKey(model);
}

/** Force empty `model` so the i-coder gateway picks from X-ICoder-Tariff allowlist. */
function clearIcoderModelInBody(init?: RequestInit): RequestInit | undefined {
  if (!init?.body || typeof init.body !== 'string') return init;
  try {
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return init;
    parsed.model = '';
    return { ...init, body: JSON.stringify(parsed) };
  } catch {
    return init;
  }
}

const IMAGE_SAMPLING_KEYS = ['temperature', 'reasoning_effort', 'extra_body', 'thinking'] as const;

function bodyCarriesImage(body: BodyInit | null | undefined): boolean {
  if (typeof body !== 'string' || !/image|inlineData|inline_data|base64/.test(body)) return false;
  try {
    return jsonHasImage(JSON.parse(body));
  } catch {
    return false;
  }
}

function jsonHasImage(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(jsonHasImage);
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (record.type === 'image_url' || record.type === 'image') return true;
  if ('inlineData' in record || 'inline_data' in record) return true;
  const source = record.source;
  if (
    source &&
    typeof source === 'object' &&
    !Array.isArray(source) &&
    (source as Record<string, unknown>).type === 'base64'
  ) {
    return true;
  }
  return Object.values(record).some(jsonHasImage);
}

/** Vision calls must not carry chat sampling. Providers such as Cloud.ru reject the extra fields. */
function stripImageSampling(init: RequestInit | undefined): RequestInit | undefined {
  if (!init?.body || typeof init.body !== 'string') return init;
  try {
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return init;
    for (const key of IMAGE_SAMPLING_KEYS) delete parsed[key];
    const generation = parsed.generationConfig;
    if (generation && typeof generation === 'object' && !Array.isArray(generation)) {
      const next = { ...(generation as Record<string, unknown>) };
      delete next.temperature;
      delete next.thinkingConfig;
      if (Object.keys(next).length === 0) delete parsed.generationConfig;
      else parsed.generationConfig = next;
    }
    return { ...init, body: JSON.stringify(parsed) };
  } catch {
    return init;
  }
}

function applyModelExtras(init: RequestInit | undefined, model: LlmModel): RequestInit | undefined {
  const extraHeaders = resolveModelHeaders(model.headers, model.apiKey);
  let next = init;
  if (Object.keys(extraHeaders).length > 0) {
    const headers = new Headers(next?.headers || {});
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
    next = { ...next, headers };
  }
  if (model.payload && next?.body && typeof next.body === 'string') {
    next = { ...next, body: mergePayloadIntoBodyJson(next.body, model.payload) };
  }
  return next;
}

export type CreateProxyModelOpts = {
  /** Short i-coder vision call: image route, no session sticky and no cached-prefix discount. */
  imageRequest?: boolean;
  /** Fired once per i-coder response that carries `icoder_usage`. */
  onUsage?: IcoderUsageListener;
  /** Autocomplete sets temperature itself. Chat presets stay out of the body. */
  skipModelRequest?: boolean;
};

/**
 * Chat model for the selected provider. Uses CORS proxy when model.proxyUrl is set.
 * openai, ollama, llama.cpp, and i-coder speak the OpenAI chat protocol.
 * Anthropic and Gemini use their own APIs.
 */
export async function createProxyModel(
  model: LlmModel,
  mode: ChatMode = 'ask',
  runId = '',
  onPhase?: StreamPhaseListener,
  requestForFetch?: () => ModelRequestSettings,
  opts?: CreateProxyModelOpts,
) {
  await ensureCodexSession(model);
  const baseURL = (model.baseURL || PROVIDERS[model.provider].baseURL).replace(/\/$/, '');
  const apiKey = await resolveApiKey(model);
  const proxyUrl = (model.proxyUrl ?? '').trim() || defaultProxyUrlFor(model.provider);
  const withSession = isIcoderFamily(model.provider);
  const gateway = !withSession && model.provider === 'openai' && isIcoderApiBase(baseURL);
  const tariffHeader = withSession
    ? {
        'X-ICoder-Tariff': icoderTariff(model.provider),
        'X-ICoder-Mode': mode,
        ...(runId.trim() ? { 'X-ICoder-Run-Id': runId.trim() } : {}),
      }
    : {};

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const target =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers || {});
    for (const [k, v] of Object.entries(tariffHeader)) {
      if (typeof v === 'string') headers.set(k, v);
    }
    const imageRequest = opts?.imageRequest === true && withSession;
    for (const [k, v] of Object.entries(llmCacheHeaders(model.provider))) {
      if (imageRequest && k.toLowerCase() === 'x-session-id') continue;
      headers.set(k, v);
    }
    if (imageRequest) headers.set('X-ICoder-Need-Image', '1');
    if (withSession && !imageRequest) {
      const prefix = getCachedPrefixTokens();
      if (prefix > 0) headers.set('X-ICoder-Cached-Prefix-Tokens', String(prefix));
    }
    let nextInit: RequestInit | undefined = { ...init, headers };
    nextInit = applyModelExtras(nextInit, model);
    if (opts?.imageRequest === true || bodyCarriesImage(init?.body)) {
      nextInit = stripImageSampling(nextInit);
    } else if (!opts?.skipModelRequest) {
      nextInit = applyModelRequestToInit(nextInit, requestForFetch?.() ?? get(modelRequest), {
        icoder: withSession,
        provider: model.provider,
        modelId: model.modelId,
      });
    }
    if (withSession) nextInit = clearIcoderModelInBody(nextInit);
    const titled = new Headers(nextInit?.headers || {});
    titled.set(LLM_APP_TITLE_HEADER, LLM_APP_TITLE);
    nextInit = { ...nextInit, headers: titled };
    const send = () =>
      fetchWithModelRatePolicy(
        model,
        () =>
          proxyFetch(proxyUrl, target, {
            ...nextInit,
            redirect: 'manual',
            ...(withSession ? { credentials: 'include' as const } : {}),
          }),
        nextInit?.signal,
      );
    let res = await send();
    if (isCodexProvider(model.provider) && (res.status === 401 || res.status === 502 || res.status === 503)) {
      await ensureCodexSession(model, { forceLogin: res.status === 401 });
      res = await send();
    }
    if (withSession && !imageRequest) noteIcoderCompletionStatus(res.status);
    if (isUnexpectedRedirectResponse(res)) {
      throw llmHttpErrorFromRedirect(res);
    }
    if (withSession) {
      return tapIcoderBalanceStream(res, applyStreamBalance, onPhase, opts?.onUsage);
    }
    if (gateway) {
      return tapIcoderBalanceStream(res, (patch) => {
        applyStreamBalance(patch);
        rememberApiKeyBalance(patch);
      });
    }
    return res;
  };

  if (model.provider === 'anthropic') {
    return createAnthropic({
      baseURL,
      apiKey,
      headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
      fetch,
    })(model.modelId);
  }
  if (model.provider === 'gemini') {
    return createGoogleGenerativeAI({
      baseURL,
      apiKey,
      fetch,
    })(model.modelId);
  }

  const provider = createOpenAI({
    baseURL,
    apiKey,
    fetch,
  });
  // i-coder: empty model — gateway rewrites from tariff allowlist.
  const modelId = withSession ? '' : model.modelId;
  return provider.chat(modelId);
}

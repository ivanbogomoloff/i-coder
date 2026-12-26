import { isDesktop } from '../platform/detect';
import { httpFetch } from '../platform/http';
import { tr } from '../i18n';
import type { LlmModel, ProviderId } from '../types';
import {
  defaultProxyUrlFor,
  icoderTariff,
  isIcoderFamily,
  isProviderId,
  PROVIDERS,
  providerHasModelCatalog as providerHasModelCatalogFlag,
  resolveByokApiKey,
} from '../types';
import { ensureCodexSession } from './codex-oauth';
import { mergePayloadIntoBody, resolveModelHeaders } from './extra';
import { fetchWithModelRatePolicy } from './rate-policy';
import { LLM_APP_TITLE, LLM_APP_TITLE_HEADER, llmCacheHeaders } from './session';

function resolveProxyUrl(model: LlmModel): string {
  return (model.proxyUrl ?? '').trim() || defaultProxyUrlFor(model.provider);
}

/** HTTP errors from the LLM provider (4xx / 5xx). */
export class LlmHttpError extends Error {
  status: number;
  statusText: string;
  reason: string;
  body: string;
  code: string;
  traceId: string;
  currentBalance: number;
  estimatedTokens: number;

  constructor(
    status: number,
    statusText: string,
    reason: string,
    body = '',
    code = '',
    traceId = '',
    currentBalance = 0,
    estimatedTokens = 0,
  ) {
    super(formatLlmHttpErrorMessage(status, statusText, reason));
    this.name = 'LlmHttpError';
    this.status = status;
    this.statusText = statusText;
    this.reason = reason;
    this.body = body;
    this.code = code;
    this.traceId = traceId;
    this.currentBalance = currentBalance;
    this.estimatedTokens = estimatedTokens;
  }
}

const PROXY_MESSAGE_CODES = [
  'proxy.rate_limit_exceeded',
  'proxy.payload_too_large',
  'proxy.missing_target',
  'proxy.invalid_target',
  'proxy.target_not_allowed',
  'proxy.upstream_error',
  'proxy.backend_unavailable',
] as const;

function proxyMessage(code: string): string | undefined {
  if (!(PROXY_MESSAGE_CODES as readonly string[]).includes(code)) return undefined;
  return tr(`lib.llm.${code}`);
}

const HTTP_STATUS_TEXT: Record<number, string> = {
  301: 'Moved Permanently',
  302: 'Found',
  303: 'See Other',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  402: 'Payment Required',
  403: 'Forbidden',
  404: 'Not Found',
  408: 'Request Timeout',
  409: 'Conflict',
  413: 'Payload Too Large',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

export function httpStatusText(status: number, fallback = ''): string {
  if (HTTP_STATUS_TEXT[status]) return HTTP_STATUS_TEXT[status];
  const trimmed = fallback.trim();
  return trimmed || `HTTP ${status}`;
}

const ERROR_MESSAGE_KEYS = [
  'message',
  'message_key',
  'error_msg',
  'error_message',
  'errorMessage',
  'code',
  'type',
  'error',
] as const;

function looksLikeJsonObject(text: string): boolean {
  const t = text.trim();
  return t.startsWith('{') && t.endsWith('}');
}

function looksLikeHtml(text: string): boolean {
  const t = text.trim().toLowerCase();
  return (
    t.startsWith('<!doctype') ||
    t.startsWith('<html') ||
    t.startsWith('<head') ||
    t.includes('<!doctype html') ||
    t.includes('<html')
  );
}

function reasonFromErrorObject(obj: Record<string, unknown>): string | null {
  const messageKey = typeof obj.message_key === 'string' ? obj.message_key.trim() : '';
  const mappedKey = messageKey ? proxyMessage(messageKey) : undefined;
  if (mappedKey) return mappedKey;

  for (const key of ERROR_MESSAGE_KEYS) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) {
      const text = v.trim();
      return proxyMessage(text) ?? text;
    }
    if (typeof v === 'number') return String(v);
  }
  return null;
}

/** Extract a human-readable reason from OpenAI-compatible / proxy error JSON. */
export function extractLlmErrorReason(body: string, fallback = ''): string {
  const raw = body.trim();
  if (!raw) return fallback;

  const tryParse = (text: string): string | null => {
    try {
      const data = JSON.parse(text) as Record<string, unknown>;
      const err = data.error;
      if (typeof err === 'string' && err.trim()) return err.trim();
      if (err && typeof err === 'object') {
        const fromObj = reasonFromErrorObject(err as Record<string, unknown>);
        if (fromObj) return fromObj;
      }
      const fromRoot = reasonFromErrorObject(data);
      if (fromRoot) return fromRoot;
      if (typeof data.detail === 'string' && data.detail.trim()) return data.detail.trim();
    } catch {
      /* not JSON */
    }
    return null;
  };

  const direct = tryParse(raw);
  if (direct) return direct;

  // Do not surface HTML error pages (CDN / provider 404) as the reason.
  if (looksLikeHtml(raw)) return fallback;

  const jsonStart = raw.indexOf('{');
  if (jsonStart >= 0) {
    const embedded = tryParse(raw.slice(jsonStart));
    if (embedded) return embedded;
  }

  // Do not surface opaque JSON blobs as the user-facing reason.
  if (looksLikeJsonObject(raw)) return fallback;

  return raw.slice(0, 400) || fallback;
}

export function formatLlmHttpErrorMessage(
  status: number,
  statusText: string,
  reason: string,
): string {
  const label = httpStatusText(status, statusText);
  const title = tr('lib.llm.httpTitle', { status, label });
  const detail = reason.trim();
  if (!detail || isTechnicalErrorReason(status, statusText, detail)) return title;
  return `${title}\n${detail}`;
}

function isTechnicalErrorReason(status: number, statusText: string, reason: string): boolean {
  const trimmed = reason.trim();
  if (!trimmed) return true;
  if (looksLikeJsonObject(trimmed)) return true;
  if (looksLikeHtml(trimmed)) return true;
  if (/^LLM upstream unavailable$/i.test(trimmed)) return true;
  const label = httpStatusText(status, statusText);
  if (trimmed === label || trimmed === `HTTP ${status}`) return true;
  if (/^(?:Ошибка|Error)\s+\d+/i.test(trimmed)) return true;
  // e.g. "404 Not Found", "502 Bad Gateway"
  if (/^\d{3}\b/.test(trimmed)) return true;
  if (HTTP_STATUS_TEXT[status] && trimmed === HTTP_STATUS_TEXT[status]) return true;
  return false;
}

/** Line under the chat «Ошибка» heading. Empty trace id still keeps the label. */
export function formatChatErrorCode(traceId: string | undefined | null): string {
  const id = (traceId ?? '').trim();
  return tr('lib.llm.errorCode', { id: id || '—' });
}

/** Provider and backend bubbles always show the error code line. */
export function providerChatErrorShowsCode(message: {
  errorStatus?: number;
  errorTraceId?: string;
}): boolean {
  return message.errorStatus != null || Boolean(message.errorTraceId?.trim());
}

/** Hand-written loop copy only. Provider and backend bodies stay out of the chat. */
function ownChatReason(err: LlmHttpError): string {
  if (err.body.trim() || isRedirectHttpStatus(err.status)) return '';
  const reason = err.reason.trim();
  if (!reason || isTechnicalErrorReason(err.status, err.statusText, reason)) return '';
  return reason;
}

/** User-facing chat copy for provider HTTP errors (emoji + plain explanation). */
export function humanizeChatError(
  err: LlmHttpError,
  provider?: string,
): { content: string; errorAction?: 'login' | 'pay' } {
  if (err.code === 'context_too_large') {
    return {
      content: tr('lib.llm.contextTooLarge'),
    };
  }
  if (err.code === 'run_budget_exceeded') {
    return {
      content: tr('lib.llm.runBudget'),
    };
  }
  if (err.code === 'personal_data_detected') {
    const reason = err.reason.trim();
    return {
      content: reason || tr('lib.llm.personalData'),
    };
  }

  if (err.status === 402) {
    if (err.currentBalance > 0) {
      return {
        content: tr('lib.llm.insufficientAfterTrim', { balance: err.currentBalance }),
        errorAction: 'pay',
      };
    }
    return {
      content: tr('lib.llm.insufficient'),
      errorAction: 'pay',
    };
  }

  if (isProviderId(provider) && isIcoderFamily(provider) && err.status === 401) {
    return {
      content: tr('lib.llm.agentNeedsTokens'),
      errorAction: 'login',
    };
  }

  const own = ownChatReason(err);

  if (err.status === 429 || err.code === 'rate_limit_exceeded') {
    return {
      content: tr('lib.llm.rateLimit'),
    };
  }
  if (err.status === 408 || err.status === 504) {
    return {
      content: own
        ? `⏱️ ${own}`
        : tr('lib.llm.timeout'),
    };
  }
  if (err.status === 413) {
    return {
      content: own
        ? `📦 ${own}`
        : tr('lib.llm.tooLarge'),
    };
  }
  if (isRedirectHttpStatus(err.status)) {
    return {
      content: tr('lib.llm.redirect'),
    };
  }
  if (err.status >= 500) {
    return {
      content: own ? `🛠️ ${own}` : tr('lib.llm.unavailable'),
    };
  }
  if (err.status === 401) {
    return {
      content: own ? `🔐 ${own}` : tr('lib.llm.unauthorized'),
    };
  }
  if (err.status === 403) {
    return {
      content: own ? `🚫 ${own}` : tr('lib.llm.forbidden'),
    };
  }
  if (err.status === 404) {
    return {
      content: own
        ? `😕 ${own}`
        : tr('lib.llm.notFound'),
    };
  }

  if (own) return { content: `😕 ${own}` };
  return { content: tr('lib.llm.failed') };
}

export function extractLlmErrorCode(body: string): string {
  const raw = body.trim();
  if (!raw) return '';
  try {
    const data = JSON.parse(raw) as { error?: { code?: unknown } };
    const code = data.error?.code;
    return typeof code === 'string' ? code.trim() : '';
  } catch {
    return '';
  }
}

function traceIdFromParsed(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const obj = data as Record<string, unknown>;
  if (typeof obj.trace_id === 'string' && obj.trace_id.trim()) return obj.trace_id.trim();
  const err = obj.error;
  if (err && typeof err === 'object') {
    const id = (err as Record<string, unknown>).trace_id;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  return '';
}

export function extractLlmErrorTraceId(body: string): string {
  const raw = body.trim();
  if (!raw) return '';
  const tryParse = (text: string): string => {
    try {
      return traceIdFromParsed(JSON.parse(text));
    } catch {
      return '';
    }
  };
  const direct = tryParse(raw);
  if (direct) return direct;
  const jsonStart = raw.indexOf('{');
  if (jsonStart >= 0) return tryParse(raw.slice(jsonStart));
  return '';
}

/** Backend middleware echoes the request trace as X-Trace-Id. */
export function traceIdFromHeaders(
  headers?: Record<string, string> | null,
): string {
  if (!headers) return '';
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== 'x-trace-id') continue;
    const id = value.trim();
    if (id) return id;
  }
  return '';
}

function finiteTokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function extractLlmErrorTokenLimit(body: string): {
  currentBalance: number;
  estimatedTokens: number;
} {
  const raw = body.trim();
  if (!raw) return { currentBalance: 0, estimatedTokens: 0 };
  try {
    const data = JSON.parse(raw) as {
      error?: { current_balance?: unknown; estimated_tokens?: unknown };
    };
    return {
      currentBalance: finiteTokenCount(data.error?.current_balance),
      estimatedTokens: finiteTokenCount(data.error?.estimated_tokens),
    };
  } catch {
    return { currentBalance: 0, estimatedTokens: 0 };
  }
}

export function llmHttpErrorFromResponse(status: number, statusText: string, body: string): LlmHttpError {
  const phrase = httpStatusText(status, statusText);
  const reason = extractLlmErrorReason(body, phrase);
  const limit = extractLlmErrorTokenLimit(body);
  return new LlmHttpError(
    status,
    phrase,
    reason,
    body,
    extractLlmErrorCode(body),
    extractLlmErrorTraceId(body),
    limit.currentBalance,
    limit.estimatedTokens,
  );
}

/** True for unexpected 3xx on prompt requests (backend must not redirect chat). */
export function isRedirectHttpStatus(status: number | undefined | null): status is number {
  return typeof status === 'number' && status >= 300 && status < 400;
}

/** True when fetch returned a redirect we refuse to follow. */
export function isUnexpectedRedirectResponse(res: Response): boolean {
  return res.type === 'opaqueredirect' || isRedirectHttpStatus(res.status);
}

/** Build LlmHttpError for a 3xx / opaque redirect on a prompt request. */
export function llmHttpErrorFromRedirect(res: Response): LlmHttpError {
  const status = isRedirectHttpStatus(res.status) ? res.status : 302;
  const location = res.headers.get('Location')?.trim() ?? '';
  const phrase = httpStatusText(status, res.statusText || 'Redirect');
  const reason = location
    ? tr('lib.llm.redirectTo', { location })
    : tr('lib.llm.redirectPlain');
  return new LlmHttpError(status, phrase, reason);
}

/** True for provider HTTP errors to surface to the user (4xx/5xx, excl. abort). */
export function isProviderHttpErrorStatus(status: number | undefined | null): status is number {
  return typeof status === 'number' && status >= 400 && status < 600;
}

/** @deprecated Prefer isProviderHttpErrorStatus — kept as alias for 4xx/5xx. */
export function isClientHttpStatus(status: number | undefined | null): status is number {
  return isProviderHttpErrorStatus(status);
}

/** Headers the browser forbids on fetch(); AI SDK may set User-Agent and break BYOK. */
function sanitizeBrowserFetchHeaders(headers: Headers): Headers {
  const out = new Headers(headers);
  for (const name of [
    'user-agent',
    'connection',
    'content-length',
    'host',
    'keep-alive',
    'transfer-encoding',
  ]) {
    out.delete(name);
  }
  return out;
}

export async function proxyFetch(
  proxyUrl: string,
  targetUrl: string,
  init: RequestInit = {},
): Promise<Response> {
  const credentials = init.credentials ?? 'omit';
  const headers = sanitizeBrowserFetchHeaders(new Headers(init.headers || {}));
  headers.set(LLM_APP_TITLE_HEADER, LLM_APP_TITLE);

  // Empty proxy → direct request (local Ollama etc.)
  if (!proxyUrl.trim()) {
    return httpFetch(targetUrl, { ...init, headers, credentials });
  }
  const url = proxyUrl.replace(/\/$/, '');
  headers.set('X-Target-URL', targetUrl);
  if (isDesktop()) headers.set('X-I-coder-desktop', '1');
  return httpFetch(url, { ...init, headers, credentials });
}

async function resolveAuthHeader(model: LlmModel, _proxyUrl: string): Promise<string> {
  return `Bearer ${resolveByokApiKey(model)}`;
}

export interface ProviderModelInfo {
  id: string;
  name?: string;
  contextLength?: number;
}

/** Providers whose /models catalog we can load into the settings picker. */
export function providerHasModelCatalog(provider: ProviderId): boolean {
  return providerHasModelCatalogFlag(provider);
}

function stripModelsPrefix(id: string): string {
  return id.replace(/^models\//, '');
}

function modelIdFromRow(row: Record<string, unknown>): string {
  const raw =
    typeof row.id === 'string' && row.id.trim()
      ? row.id
      : typeof row.name === 'string' && row.name.trim() && !row.model
        ? row.name
        : typeof row.model === 'string'
          ? row.model
          : '';
  return stripModelsPrefix(raw.trim());
}

function modelNameFromRow(row: Record<string, unknown>, id: string): string | undefined {
  const candidates = [row.name, row.display_name, row.displayName];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const name = stripModelsPrefix(candidate.trim());
    if (name && name !== id) return name;
  }
  return undefined;
}

function contextLengthFromRow(row: Record<string, unknown>): number | undefined {
  const meta = row.meta;
  const metaCtx =
    meta && typeof meta === 'object' && !Array.isArray(meta)
      ? (meta as Record<string, unknown>).n_ctx_train
      : undefined;
  const ctxRaw = row.context_length ?? row.contextLength ?? row.max_model_len ?? row.inputTokenLimit ?? metaCtx;
  return typeof ctxRaw === 'number' && Number.isFinite(ctxRaw) && ctxRaw > 0 ? Math.floor(ctxRaw) : undefined;
}

/** Gemini lists methods. Keep chat and embedding models, drop the rest when the field is present. */
function keepsCatalogRow(row: Record<string, unknown>): boolean {
  const methods = row.supportedGenerationMethods;
  if (!Array.isArray(methods)) return true;
  return methods.some((method) => method === 'generateContent' || method === 'embedContent');
}

function parseProviderModelsPayload(json: unknown): ProviderModelInfo[] {
  const root = json as { data?: unknown; models?: unknown };
  const list = Array.isArray(root?.data)
    ? root.data
    : Array.isArray(root?.models)
      ? root.models
      : Array.isArray(json)
        ? json
        : [];

  const out: ProviderModelInfo[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (!keepsCatalogRow(row)) continue;
    const id = modelIdFromRow(row);
    if (!id) continue;
    const name = modelNameFromRow(row, id);
    const contextLength = contextLengthFromRow(row);
    out.push({
      id,
      ...(name ? { name } : {}),
      ...(contextLength != null ? { contextLength } : {}),
    });
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

async function fetchModelsResponse(model: LlmModel): Promise<Response> {
  await ensureCodexSession(model);
  const base = (model.baseURL || PROVIDERS[model.provider].baseURL).replace(/\/$/, '');
  const proxyUrl = resolveProxyUrl(model);
  const headers: Record<string, string> = { Accept: 'application/json' };
  let target = `${base}/models`;
  if (model.provider === 'anthropic') {
    headers['x-api-key'] = model.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else if (model.provider === 'gemini') {
    headers['x-goog-api-key'] = model.apiKey;
    target = `${base}/models?pageSize=100`;
  } else {
    headers.Authorization = await resolveAuthHeader(model, proxyUrl);
  }
  Object.assign(headers, resolveModelHeaders(model.headers, model.apiKey));
  if (isIcoderFamily(model.provider)) {
    headers['X-ICoder-Tariff'] = icoderTariff(model.provider);
  }
  Object.assign(headers, llmCacheHeaders(model.provider));
  const send = () =>
    fetchWithModelRatePolicy(model, () =>
      proxyFetch(proxyUrl, target, {
        method: 'GET',
        headers,
        ...(isIcoderFamily(model.provider) ? { credentials: 'include' as const } : {}),
      }),
    );
  let res = await send();
  if (model.provider === 'codex' && (res.status === 401 || res.status === 502 || res.status === 503)) {
    await ensureCodexSession(model, { forceLogin: res.status === 401 });
    res = await send();
  }
  return res;
}

export async function listProviderModels(model: LlmModel): Promise<ProviderModelInfo[]> {
  const res = await fetchModelsResponse(model);
  if (!res.ok) {
    const text = await res.text();
    if (isProviderHttpErrorStatus(res.status)) {
      throw llmHttpErrorFromResponse(res.status, res.statusText, text);
    }
    throw new Error(tr('lib.llm.modelsLoadFailed', { status: res.status, detail: text.slice(0, 200) }));
  }
  const json = await res.json();
  return parseProviderModelsPayload(json);
}

export async function testModelConnection(
  model: LlmModel,
  preloaded?: ProviderModelInfo[],
): Promise<string> {
  const catalog = preloaded ?? (await listProviderModels(model));
  const modelId = model.modelId.trim();
  if (modelId && catalog.length > 0) {
    const found = catalog.some((m) => m.id === modelId);
    if (!found) {
      throw new Error(tr('lib.llm.modelMissing', { model: modelId, count: catalog.length }));
    }
    return tr('lib.llm.connectionModelFound', { model: modelId });
  }
  return catalog.length
    ? tr('lib.llm.connectionCount', { count: catalog.length })
    : tr('lib.llm.connectionOk');
}

export interface ChatCompletionParams {
  model: LlmModel;
  messages: { role: string; content: string | null; tool_call_id?: string; tool_calls?: unknown[]; name?: string }[];
  tools?: unknown[];
  tool_choice?: unknown;
  stream?: boolean;
  signal?: AbortSignal;
  /** Written after model.payload so a short completion is not raised by chat sampling. */
  maxTokens?: number;
  /** BYOK only. i-coder temperature goes in headers; the gateway builds the body. */
  temperature?: number;
  /** Extra headers. Applied last. Used by inline autocomplete (`X-ICoder-Mode: complete`). */
  headers?: Record<string, string>;
  /** Written after model.payload. Qwen FIM autocomplete stops on these strings. */
  stop?: string[];
}

export async function chatCompletions(params: ChatCompletionParams): Promise<Response> {
  await ensureCodexSession(params.model);
  const base = (params.model.baseURL || PROVIDERS[params.model.provider].baseURL).replace(/\/$/, '');
  const target = `${base}/chat/completions`;
  const icoder = isIcoderFamily(params.model.provider);
  const body = mergePayloadIntoBody(
    {
      // i-coder gateway picks upstream model from X-ICoder-Tariff allowlist.
      model: icoder ? '' : params.model.modelId,
      messages: params.messages,
      tools: params.tools,
      tool_choice: params.tool_choice,
      stream: params.stream ?? true,
    },
    params.model.payload,
  );
  if (params.maxTokens != null && params.maxTokens > 0) {
    body.max_tokens = Math.floor(params.maxTokens);
  }
  if (!icoder && params.temperature != null) {
    body.temperature = params.temperature;
  }
  if (params.model.provider === 'codex') {
    delete body.temperature;
    delete body.extra_body;
    if (body.reasoning_effort === 'none') delete body.reasoning_effort;
  }
  if (params.stop && params.stop.length > 0) {
    body.stop = params.stop;
  }
  const proxyUrl = resolveProxyUrl(params.model);
  const authorization = await resolveAuthHeader(params.model, proxyUrl);
  const headers: Record<string, string> = {
    Authorization: authorization,
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
    ...resolveModelHeaders(params.model.headers, params.model.apiKey),
  };
  if (icoder) {
    headers['X-ICoder-Tariff'] = icoderTariff(params.model.provider);
  }
  Object.assign(headers, llmCacheHeaders(params.model.provider));
  if (params.headers) {
    for (const [key, value] of Object.entries(params.headers)) {
      if (!key || value == null || value === '') continue;
      headers[key] = value;
    }
  }
  const send = () =>
    fetchWithModelRatePolicy(
      params.model,
      () =>
        proxyFetch(proxyUrl, target, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: params.signal,
          ...(icoder ? { credentials: 'include' as const } : {}),
        }),
      params.signal,
    );
  let res = await send();
  if (params.model.provider === 'codex' && (res.status === 401 || res.status === 502 || res.status === 503)) {
    await ensureCodexSession(params.model, { forceLogin: res.status === 401 });
    res = await send();
  }
  if (!res.ok) {
    const text = await res.text();
    if (isProviderHttpErrorStatus(res.status)) {
      throw llmHttpErrorFromResponse(res.status, res.statusText, text);
    }
    throw new Error(`LLM error (${res.status}): ${text.slice(0, 400)}`);
  }
  return res;
}

/** Ollama native generate. True for the Ollama provider and any base URL on port 11434. */
export function usesOllamaRawGenerate(model: LlmModel): boolean {
  if (model.provider === 'ollama') return true;
  const base = model.baseURL.trim();
  if (!base) return false;
  try {
    return new URL(base).port === '11434';
  } catch {
    return /:11434(?:\/|$)/.test(base);
  }
}

/** `{origin}/api/generate`, dropping a trailing `/v1` from the OpenAI-compatible base URL. */
export function ollamaGenerateUrl(model: LlmModel): string {
  const base = (model.baseURL || PROVIDERS[model.provider].baseURL).replace(/\/$/, '');
  const origin = base.replace(/\/v1$/, '');
  return `${origin}/api/generate`;
}

export async function ollamaRawGenerate(params: {
  model: LlmModel;
  prompt: string;
  numPredict: number;
  temperature: number;
  stop: string[];
  signal?: AbortSignal;
}): Promise<string> {
  const target = ollamaGenerateUrl(params.model);
  const proxyUrl = resolveProxyUrl(params.model);
  const authorization = await resolveAuthHeader(params.model, proxyUrl);
  const headers: Record<string, string> = {
    Authorization: authorization,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...resolveModelHeaders(params.model.headers, params.model.apiKey),
  };
  const res = await fetchWithModelRatePolicy(
    params.model,
    () =>
      proxyFetch(proxyUrl, target, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: params.model.modelId,
          prompt: params.prompt,
          raw: true,
          stream: false,
          options: {
            temperature: params.temperature,
            num_predict: Math.floor(params.numPredict),
            stop: params.stop,
          },
        }),
        signal: params.signal,
      }),
    params.signal,
  );
  if (!res.ok) {
    const text = await res.text();
    if (isProviderHttpErrorStatus(res.status)) {
      throw llmHttpErrorFromResponse(res.status, res.statusText, text);
    }
    throw new Error(`LLM error (${res.status}): ${text.slice(0, 400)}`);
  }
  const json = (await res.json()) as { response?: unknown };
  return typeof json.response === 'string' ? json.response : '';
}

/** llama.cpp native /completion. Used for FIM autocomplete on the llama.cpp provider. */
export function usesLlamaCppRawCompletion(model: LlmModel): boolean {
  return model.provider === 'llamacpp';
}

/** `{origin}/completion`, dropping a trailing `/v1` from the OpenAI-compatible base URL. */
export function llamaCppCompletionUrl(model: LlmModel): string {
  const base = (model.baseURL || PROVIDERS[model.provider].baseURL).replace(/\/$/, '');
  const origin = base.replace(/\/v1$/, '');
  return `${origin}/completion`;
}

export async function llamaCppRawCompletion(params: {
  model: LlmModel;
  prompt: string;
  numPredict: number;
  temperature: number;
  stop: string[];
  signal?: AbortSignal;
}): Promise<string> {
  const target = llamaCppCompletionUrl(params.model);
  const proxyUrl = resolveProxyUrl(params.model);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(params.model.apiKey ? { Authorization: `Bearer ${params.model.apiKey}` } : {}),
    ...resolveModelHeaders(params.model.headers, params.model.apiKey),
  };
  const res = await fetchWithModelRatePolicy(
    params.model,
    () =>
      proxyFetch(proxyUrl, target, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          prompt: params.prompt,
          n_predict: Math.floor(params.numPredict),
          temperature: params.temperature,
          stop: params.stop,
          stream: false,
        }),
        signal: params.signal,
      }),
    params.signal,
  );
  if (!res.ok) {
    const text = await res.text();
    if (isProviderHttpErrorStatus(res.status)) {
      throw llmHttpErrorFromResponse(res.status, res.statusText, text);
    }
    throw new Error(`LLM error (${res.status}): ${text.slice(0, 400)}`);
  }
  const json = (await res.json()) as { content?: unknown };
  return typeof json.content === 'string' ? json.content : '';
}

export async function* streamChatText(res: Response): AsyncGenerator<{
  content?: string;
  tool_calls?: { index: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }[];
  finish_reason?: string | null;
}> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n');
    buffer = parts.pop() ?? '';
    for (const line of parts) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        const json = JSON.parse(data);
        const choice = json.choices?.[0];
        if (!choice) continue;
        yield {
          content: choice.delta?.content,
          tool_calls: choice.delta?.tool_calls,
          finish_reason: choice.finish_reason,
        };
      } catch {
        /* skip bad chunk */
      }
    }
  }
}

export async function readChatJson(res: Response): Promise<{
  content: string;
  tool_calls?: {
    id: string;
    type: string;
    function: { name: string; arguments: string };
  }[];
  finish_reason?: string;
}> {
  const json = await res.json();
  const choice = json.choices?.[0];
  return {
    content: choice?.message?.content ?? '',
    tool_calls: choice?.message?.tool_calls,
    finish_reason: choice?.finish_reason,
  };
}

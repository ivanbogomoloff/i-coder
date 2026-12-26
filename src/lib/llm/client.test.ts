import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isDesktop } from '../platform/detect';
import type { LlmModel } from '../types';

vi.mock('../platform/detect', () => ({
  isDesktop: vi.fn(() => false),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => 9),
}));
import { createIcoderLiteBuiltinModel, createIcoderProBuiltinModel } from '../types';
import {
  chatCompletions,
  listProviderModels,
  llamaCppCompletionUrl,
  llamaCppRawCompletion,
  ollamaGenerateUrl,
  ollamaRawGenerate,
  extractLlmErrorReason,
  extractLlmErrorTraceId,
  formatChatErrorCode,
  humanizeChatError,
  isUnexpectedRedirectResponse,
  LlmHttpError,
  llmHttpErrorFromRedirect,
  llmHttpErrorFromResponse,
  providerHasModelCatalog,
  proxyFetch,
  traceIdFromHeaders,
} from './client';
import { LLM_APP_TITLE, LLM_APP_TITLE_HEADER, resetLlmSessionIdForTests } from './session';

function openaiModel(overrides: Partial<LlmModel> = {}): LlmModel {
  return {
    id: 'openai-1',
    name: 'OpenAI',
    provider: 'openai',
    baseURL: 'https://api.openai.com/v1',
    modelId: 'gpt-4o',
    apiKey: 'sk-test',
    proxyUrl: '',
    contextWindow: null,
    ...overrides,
  };
}

describe('providerHasModelCatalog', () => {
  it('is false for i-coder (gateway picks model by tariff)', () => {
    expect(providerHasModelCatalog('icoder_lite')).toBe(false);
    expect(providerHasModelCatalog('icoder_pro')).toBe(false);
  });

  it('is true for providers with a /models picker', () => {
    expect(providerHasModelCatalog('openai')).toBe(true);
    expect(providerHasModelCatalog('ollama')).toBe(true);
    expect(providerHasModelCatalog('llamacpp')).toBe(true);
    expect(providerHasModelCatalog('anthropic')).toBe(true);
    expect(providerHasModelCatalog('gemini')).toBe(true);
  });
});

describe('extractLlmErrorReason', () => {
  it('maps proxy message_key', () => {
    expect(
      extractLlmErrorReason(
        JSON.stringify({ error: { message_key: 'proxy.rate_limit_exceeded' } }),
      ),
    ).toContain('Too many requests');
  });

  it('reads nested error.message', () => {
    expect(
      extractLlmErrorReason(JSON.stringify({ error: { message: 'model is not available' } })),
    ).toBe('model is not available');
  });

  it('reads root error_msg', () => {
    expect(extractLlmErrorReason('{"error_msg":"404 Not Found"}', 'Not Found')).toBe(
      '404 Not Found',
    );
    expect(extractLlmErrorReason('{"error_msg":"model is disabled"}')).toBe('model is disabled');
  });

  it('falls back when body is opaque JSON without known fields', () => {
    expect(extractLlmErrorReason('{"foo":1}', 'Not Found')).toBe('Not Found');
  });
});

describe('extractLlmErrorTraceId', () => {
  it('reads error.trace_id and a JSON blob embedded in text', () => {
    expect(
      extractLlmErrorTraceId(
        JSON.stringify({ error: { message: 'nope', trace_id: 'tid-body' } }),
      ),
    ).toBe('tid-body');
    expect(extractLlmErrorTraceId('upstream said {"error":{"trace_id":"tid-embed"}}')).toBe(
      'tid-embed',
    );
  });
});

describe('formatChatErrorCode', () => {
  it('always prints the label, with a dash when the trace id is missing', () => {
    expect(formatChatErrorCode('tid-1')).toBe('Error code: tid-1');
    expect(formatChatErrorCode('  ')).toBe('Error code: —');
    expect(traceIdFromHeaders({ 'X-Trace-Id': 'tid-header' })).toBe('tid-header');
  });
});

describe('humanizeChatError', () => {
  it('hides provider details on 403', () => {
    const err = llmHttpErrorFromResponse(
      403,
      'Forbidden',
      JSON.stringify({
        error: { message: 'model is not available for your token tariff', trace_id: 'tid-403' },
      }),
    );
    const content = humanizeChatError(err).content;
    expect(content).toBe('🚫 Access denied.');
    expect(content).not.toContain('tariff');
    expect(err.traceId).toBe('tid-403');
  });

  it('explains a context window rejection without asking to pay', () => {
    const err = llmHttpErrorFromResponse(
      413,
      'Payload Too Large',
      JSON.stringify({ error: { code: 'context_too_large', message: 'Слишком большой контекст' } }),
    );
    const view = humanizeChatError(err);
    expect(err.code).toBe('context_too_large');
    expect(view.errorAction).toBeUndefined();
    expect(view.content).toContain('start a new chat');
  });

  it('shows the proxy personal-data phrase instead of a generic failure', () => {
    const phrase =
      'В запросе найден адрес электронной почты. Уберите персональные данные и повторите запрос.';
    const err = llmHttpErrorFromResponse(
      400,
      'Bad Request',
      JSON.stringify({
        error: {
          code: 'personal_data_detected',
          message_key: 'proxy.personal_data_detected',
          message: phrase,
        },
      }),
    );
    const content = humanizeChatError(err).content;
    expect(err.code).toBe('personal_data_detected');
    expect(content).toBe(phrase);
    expect(content).not.toContain('Не удалось выполнить запрос');
  });

  it('uses a fallback when a personal-data error has no phrase', () => {
    const err = new LlmHttpError(400, 'Bad Request', '', '', 'personal_data_detected');
    expect(humanizeChatError(err).content).toBe(
      'The request contains personal data. Remove it and try again.',
    );
  });

  it('explains a per-task token cap without asking to pay', () => {
    const err = llmHttpErrorFromResponse(
      403,
      'Forbidden',
      JSON.stringify({ error: { code: 'run_budget_exceeded', message: 'Лимит на одну задачу исчерпан' } }),
    );
    const view = humanizeChatError(err);
    expect(err.code).toBe('run_budget_exceeded');
    expect(view.errorAction).toBeUndefined();
    expect(view.content).toContain('protect your main balance');
  });

  it('asks to pay when the balance itself is empty', () => {
    const err = llmHttpErrorFromResponse(
      402,
      'Payment Required',
      JSON.stringify({ error: { code: 'insufficient_tokens', message: 'Недостаточно токенов на счету' } }),
    );
    const view = humanizeChatError(err);
    expect(err.currentBalance).toBe(0);
    expect(view.errorAction).toBe('pay');
    expect(view.content).toContain('Not enough tokens on the account');
  });

  it('mentions the remaining balance when a trimmed context still does not fit', () => {
    const err = llmHttpErrorFromResponse(
      402,
      'Payment Required',
      JSON.stringify({
        error: {
          code: 'insufficient_tokens',
          message: 'Недостаточно токенов на счету для такого контекста',
          current_balance: 282,
          estimated_tokens: 5000,
        },
      }),
    );
    const view = humanizeChatError(err);
    expect(err.code).toBe('insufficient_tokens');
    expect(err.currentBalance).toBe(282);
    expect(err.estimatedTokens).toBe(5000);
    expect(view.errorAction).toBe('pay');
    expect(view.content).toContain('282');
    expect(view.content).toContain('context was shortened');
  });

  it('asks to login on icoder 401', () => {
    const err = new LlmHttpError(401, 'Unauthorized', 'unauthorized');
    expect(humanizeChatError(err, 'icoder_lite').errorAction).toBe('login');
  });

  it('hides technical 404 / raw JSON from chat', () => {
    const fromBody = llmHttpErrorFromResponse(404, 'Not Found', '{"error_msg":"404 Not Found"}');
    const content = humanizeChatError(fromBody).content;
    expect(content).toBe('😕 The model or provider service was not found. Try again.');
    expect(content).not.toContain('error_msg');
    expect(content).not.toContain('{');
  });

  it('hides upstream HTML 404 from chat', () => {
    const html =
      '<!DOCTYPE html><html data-dpl-id="dpl_x"><head><meta charSet="utf-8"/></head></html>';
    const fromBody = llmHttpErrorFromResponse(404, 'Not Found', html);
    const content = humanizeChatError(fromBody).content;
    expect(content).toBe('😕 The model or provider service was not found. Try again.');
    expect(content).not.toContain('<!DOCTYPE');
    expect(content).not.toContain('<html');
  });

  it('hides gateway upstream_unavailable message for 404', () => {
    const fromBody = llmHttpErrorFromResponse(
      404,
      'Not Found',
      JSON.stringify({ error: { code: 'upstream_unavailable', message: 'LLM upstream unavailable' } }),
    );
    const content = humanizeChatError(fromBody).content;
    expect(content).toBe('😕 The model or provider service was not found. Try again.');
    expect(content).not.toContain('LLM upstream unavailable');
  });

  it('hides provider error_msg for 404', () => {
    const err = llmHttpErrorFromResponse(404, 'Not Found', '{"error_msg":"model is disabled"}');
    const content = humanizeChatError(err).content;
    expect(content).toBe('😕 The model or provider service was not found. Try again.');
    expect(content).not.toContain('model is disabled');
  });

  it('hides redirect target from chat', () => {
    const err = new LlmHttpError(302, 'Found', 'Неожиданный редирект на /login');
    const content = humanizeChatError(err).content;
    expect(content).toBe('🔀 Unexpected redirect from the server. Try again later or switch models.');
    expect(content).not.toContain('/login');
  });

  it('keeps a hand-written explanation when the client built the error', () => {
    const err = new LlmHttpError(
      502,
      'Bad Gateway',
      'Модель не вернула итоговый ответ. Попробуйте повторить запрос.',
    );
    expect(humanizeChatError(err).content).toContain('Модель не вернула итоговый ответ');
  });

  it('asks to wait on provider rate limit instead of the raw message', () => {
    const fromProvider = llmHttpErrorFromResponse(
      429,
      'Too Many Requests',
      JSON.stringify({ error: { message: 'Rate limit exceeded', type: 'rate_limit_error' } }),
    );
    const fromGateway = llmHttpErrorFromResponse(
      429,
      'Too Many Requests',
      JSON.stringify({
        error: {
          code: 'rate_limit_exceeded',
          message: 'Too many LLM requests. Please wait and try again.',
        },
      }),
    );

    for (const err of [fromProvider, fromGateway]) {
      const content = humanizeChatError(err).content;
      expect(content).toBe(
        '⏳ Too many requests. Wait a moment and try again.',
      );
      expect(content).not.toMatch(/rate limit|too many llm/i);
    }
  });

  it('uses fallback copy for technical 5xx', () => {
    const err = new LlmHttpError(500, 'Internal Server Error', 'Internal Server Error');
    expect(humanizeChatError(err).content).toBe(
      '🛠️ The service is temporarily unavailable. Try again later.',
    );
  });
});

describe('redirect helpers', () => {
  it('detects 3xx and builds LlmHttpError with Location', () => {
    const res = new Response('', {
      status: 307,
      headers: { Location: 'https://example.test/login' },
    });
    expect(isUnexpectedRedirectResponse(res)).toBe(true);
    const err = llmHttpErrorFromRedirect(res);
    expect(err.status).toBe(307);
    expect(err.reason).toContain('https://example.test/login');
  });
});

describe('proxyFetch', () => {
  const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));

  beforeEach(() => {
    fetchMock.mockClear();
    vi.mocked(isDesktop).mockReturnValue(false);
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('routes i-coder via CORS proxy with X-Target-URL', async () => {
    await proxyFetch(
      'http://localhost:8787/proxy',
      'https://llm.i-coder.internal/v1/chat/completions',
      {
        method: 'POST',
        body: '{"model":"","messages":[]}',
        credentials: 'include',
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:8787/proxy');
    expect(init.credentials).toBe('include');
    expect(new Headers(init.headers).get('X-Target-URL')).toBe(
      'https://llm.i-coder.internal/v1/chat/completions',
    );
    expect(new Headers(init.headers).get(LLM_APP_TITLE_HEADER)).toBe(LLM_APP_TITLE);
  });

  it('uses CORS proxy with X-Target-URL for other hosts', async () => {
    await proxyFetch('http://localhost:8787/proxy', 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer sk' },
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:8787/proxy');
    expect(new Headers(init.headers).get('X-Target-URL')).toBe(
      'https://api.openai.com/v1/chat/completions',
    );
    expect(new Headers(init.headers).get('X-I-coder-desktop')).toBeNull();
    expect(new Headers(init.headers).get(LLM_APP_TITLE_HEADER)).toBe(LLM_APP_TITLE);
  });

  it('sends X-I-coder-desktop from the desktop client', async () => {
    vi.mocked(isDesktop).mockReturnValue(true);
    await proxyFetch('http://localhost:8787/proxy', 'https://llm.i-coder.internal/v1/chat/completions', {
      method: 'POST',
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get('X-I-coder-desktop')).toBe('1');
    expect(headers.get('X-Target-URL')).toBe('https://llm.i-coder.internal/v1/chat/completions');
  });

  it('fetches target directly when proxyUrl is empty', async () => {
    await proxyFetch('', 'http://localhost:11434/v1/chat/completions', { method: 'GET' });
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:11434/v1/chat/completions');
    const headers = new Headers((fetchMock.mock.calls[0] as [string, RequestInit])[1]?.headers);
    expect(headers.get('X-I-coder-desktop')).toBeNull();
    expect(headers.get(LLM_APP_TITLE_HEADER)).toBe(LLM_APP_TITLE);
  });

  it('does not send X-I-coder-desktop on a direct desktop request', async () => {
    vi.mocked(isDesktop).mockReturnValue(true);
    await proxyFetch('', 'http://localhost:11434/v1/chat/completions', { method: 'GET' });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get('X-I-coder-desktop')).toBeNull();
    expect(new Headers(init.headers).get(LLM_APP_TITLE_HEADER)).toBe(LLM_APP_TITLE);
    expect(new Headers(init.headers).get('X-Desktop-Target')).toBe(
      'http://localhost:11434/v1/chat/completions',
    );
  });
});

describe('chatCompletions', () => {
  const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));

  beforeEach(() => {
    fetchMock.mockClear();
    vi.mocked(isDesktop).mockReturnValue(false);
    vi.stubGlobal('fetch', fetchMock);
    resetLlmSessionIdForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends empty model and X-ICoder-Tariff for i-coder lite', async () => {
    await chatCompletions({
      model: {
        ...createIcoderLiteBuiltinModel(),
        modelId: 'yandexgpt-lite/latest',
      },
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:8787/proxy');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('');
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.stream).toBe(true);
    const headers = new Headers(init.headers);
    expect(headers.get('X-Target-URL')).toBe(
      'https://llm.i-coder.internal/v1/chat/completions',
    );
    expect(headers.get('X-ICoder-Tariff')).toBe('lite');
    expect(headers.get('Authorization')).toBe('Bearer icoder');
    expect(headers.get(LLM_APP_TITLE_HEADER)).toBe(LLM_APP_TITLE);
    expect(init.credentials).toBe('include');
  });

  it('sends X-ICoder-Tariff pro for i-coder pro via /proxy', async () => {
    await chatCompletions({
      model: createIcoderProBuiltinModel(),
      messages: [{ role: 'user', content: 'hi' }],
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:8787/proxy');
    expect(JSON.parse(String(init.body)).model).toBe('');
    const headers = new Headers(init.headers);
    expect(headers.get('X-ICoder-Tariff')).toBe('pro');
    expect(headers.get('X-Target-URL')).toBe(
      'https://llm.i-coder.internal/v1/chat/completions',
    );
  });

  it('falls back to default proxy when icoder proxyUrl is empty', async () => {
    await chatCompletions({
      model: { ...createIcoderLiteBuiltinModel(), proxyUrl: '' },
      messages: [{ role: 'user', content: 'hi' }],
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:8787/proxy');
    expect(new Headers(init.headers).get('X-Target-URL')).toBe(
      'https://llm.i-coder.internal/v1/chat/completions',
    );
  });

  it('keeps model id for non-icoder providers', async () => {
    await chatCompletions({
      model: openaiModel(),
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(JSON.parse(String(init.body)).model).toBe('gpt-4o');
    expect(new Headers(init.headers).get('X-ICoder-Tariff')).toBeNull();
    expect(new Headers(init.headers).get(LLM_APP_TITLE_HEADER)).toBe(LLM_APP_TITLE);
  });

  it('merges model headers and payload into the request', async () => {
    await chatCompletions({
      model: openaiModel({
        headers: { 'X-Extra': '1', 'X-Auth': 'tok-{api_key}', 'X-Title': 'hijack' },
        payload: { temperature: 0.1, model: 'nope', stream: false },
      }),
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get('X-Extra')).toBe('1');
    expect(headers.get('X-Auth')).toBe('tok-sk-test');
    expect(headers.get(LLM_APP_TITLE_HEADER)).toBe(LLM_APP_TITLE);
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('gpt-4o');
    expect(body.stream).toBe(true);
    expect(body.temperature).toBe(0.1);
  });

  it('lets autocomplete cap tokens after payload and send completion headers', async () => {
    await chatCompletions({
      model: openaiModel({
        payload: { temperature: 0.7, max_tokens: 8000 },
      }),
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      maxTokens: 256,
      temperature: 0,
      headers: { 'X-ICoder-Mode': 'complete', 'X-ICoder-Thinking': '0' },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.max_tokens).toBe(256);
    expect(body.temperature).toBe(0);
    const headers = new Headers(init.headers);
    expect(headers.get('X-ICoder-Mode')).toBe('complete');
    expect(headers.get('X-ICoder-Thinking')).toBe('0');
  });

  it('drops Codex temperature on chat completions', async () => {
    await chatCompletions({
      model: openaiModel({
        provider: 'codex',
        baseURL: 'http://127.0.0.1:10531/v1',
        modelId: 'gpt-5.4',
        apiKey: '',
        payload: { temperature: 0.7, extra_body: { chat_template_kwargs: { enable_thinking: true } } },
      }),
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      temperature: 0,
    });

    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body.temperature).toBeUndefined();
    expect(body.extra_body).toBeUndefined();
  });

  it('writes stop after payload so a FIM completion is not overridden', async () => {
    await chatCompletions({
      model: openaiModel({ payload: { stop: ['nope'] } }),
      messages: [{ role: 'user', content: '<|fim_middle|>' }],
      stream: false,
      stop: ['<|im_end|>', '<code_before>'],
    });

    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body.stop).toEqual(['<|im_end|>', '<code_before>']);
    expect(body.messages).toEqual([{ role: 'user', content: '<|fim_middle|>' }]);
  });
});

describe('ollama raw generate', () => {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ response: 'return 1;' }), { status: 200 }),
  );

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('drops /v1 and posts raw FIM options', async () => {
    const model = openaiModel({
      provider: 'ollama',
      baseURL: 'http://localhost:11434/v1',
      modelId: 'qwen2.5-coder:1.5b-base',
      apiKey: '',
    });
    expect(ollamaGenerateUrl(model)).toBe('http://localhost:11434/api/generate');

    const text = await ollamaRawGenerate({
      model,
      prompt: '<|fim_prefix|>x<|fim_suffix|><|fim_middle|>',
      numPredict: 256,
      temperature: 0,
      stop: ['<|im_end|>'],
    });

    expect(text).toBe('return 1;');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/api/generate');
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'qwen2.5-coder:1.5b-base',
      prompt: '<|fim_prefix|>x<|fim_suffix|><|fim_middle|>',
      raw: true,
      stream: false,
      options: {
        temperature: 0,
        num_predict: 256,
        stop: ['<|im_end|>'],
      },
    });
  });
});

describe('provider model catalogs', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads Anthropic models with x-api-key and display_name', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5', type: 'model' }],
        }),
        { status: 200 },
      ),
    );
    const list = await listProviderModels(
      openaiModel({
        provider: 'anthropic',
        baseURL: 'https://api.anthropic.com/v1',
        apiKey: 'sk-ant',
        modelId: 'claude-sonnet-4-5',
      }),
    );
    expect(list).toEqual([{ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/models');
    const headers = new Headers(init.headers);
    expect(headers.get('x-api-key')).toBe('sk-ant');
    expect(headers.get('anthropic-version')).toBe('2023-06-01');
    expect(headers.get('anthropic-dangerous-direct-browser-access')).toBe('true');
    expect(headers.get('Authorization')).toBeNull();
  });

  it('loads Gemini models, strips the models/ prefix, and drops unsupported methods', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-2.5-flash',
              displayName: 'Gemini 2.5 Flash',
              inputTokenLimit: 1048576,
              supportedGenerationMethods: ['generateContent', 'countTokens'],
            },
            {
              name: 'models/text-embedding-004',
              displayName: 'Embedding',
              inputTokenLimit: 2048,
              supportedGenerationMethods: ['embedContent'],
            },
            {
              name: 'models/aqa',
              displayName: 'AQA',
              supportedGenerationMethods: ['generateAnswer'],
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const list = await listProviderModels(
      openaiModel({
        provider: 'gemini',
        baseURL: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'gem-key',
        modelId: 'gemini-2.5-flash',
      }),
    );
    expect(list).toEqual([
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', contextLength: 1048576 },
      { id: 'text-embedding-004', name: 'Embedding', contextLength: 2048 },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100');
    const headers = new Headers(init.headers);
    expect(headers.get('x-goog-api-key')).toBe('gem-key');
    expect(headers.get('Authorization')).toBeNull();
  });

  it('reads llama.cpp context from meta.n_ctx_train', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ data: [{ id: 'model.gguf', meta: { n_ctx_train: 32768 } }] }),
        { status: 200 },
      ),
    );
    const list = await listProviderModels(
      openaiModel({
        provider: 'llamacpp',
        baseURL: 'http://localhost:8080/v1',
        apiKey: '',
        modelId: '',
      }),
    );
    expect(list).toEqual([{ id: 'model.gguf', contextLength: 32768 }]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:8080/v1/models');
    expect(new Headers(init.headers).get('Authorization')).toMatch(/^Bearer/);
  });
});

describe('llama.cpp raw completion', () => {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ content: 'return 1;' }), { status: 200 }),
  );

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('drops /v1 and posts a native completion', async () => {
    const model = openaiModel({
      provider: 'llamacpp',
      baseURL: 'http://localhost:8080/v1',
      modelId: 'model.gguf',
      apiKey: 'local-key',
    });
    expect(llamaCppCompletionUrl(model)).toBe('http://localhost:8080/completion');

    const text = await llamaCppRawCompletion({
      model,
      prompt: '<|fim_prefix|>x<|fim_suffix|><|fim_middle|>',
      numPredict: 256,
      temperature: 0,
      stop: ['<|im_end|>'],
    });

    expect(text).toBe('return 1;');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:8080/completion');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer local-key');
    expect(JSON.parse(String(init.body))).toEqual({
      prompt: '<|fim_prefix|>x<|fim_suffix|><|fim_middle|>',
      n_predict: 256,
      temperature: 0,
      stop: ['<|im_end|>'],
      stream: false,
    });
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import type { ChatMode, LlmModel } from '../types';
import { apiKeyTokenBalance } from './icoder-balance';
import { createIcoderLiteBuiltinModel, createIcoderProBuiltinModel } from '../types';
import { resetCachedPrefixForTests, setCachedPrefixTokens, isCachedPrefixSessionWarm } from './cached-prefix';
import { LLM_APP_TITLE, LLM_APP_TITLE_HEADER, resetLlmSessionIdForTests } from './session';

const proxyFetch = vi.hoisted(() =>
  vi.fn(async () => new Response('{}', { status: 200 })),
);

let capturedFetch: typeof globalThis.fetch | undefined;
let capturedChatId: string | undefined;
let capturedAnthropicHeaders: Record<string, string> | undefined;
let capturedGoogleBase: string | undefined;

vi.mock('./client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./client')>();
  return {
    ...actual,
    proxyFetch: (...args: unknown[]) => proxyFetch(...args),
  };
});

vi.mock('@ai-sdk/openai', () => ({
  createOpenAI: (opts: { fetch: typeof globalThis.fetch }) => {
    capturedFetch = opts.fetch;
    return {
      chat: (id: string) => {
        capturedChatId = id;
        return { modelId: id };
      },
    };
  },
}));

vi.mock('@ai-sdk/anthropic', () => ({
  createAnthropic: (opts: { fetch: typeof globalThis.fetch; headers?: Record<string, string> }) => {
    capturedAnthropicHeaders = opts.headers;
    return (id: string) => {
      capturedChatId = id;
      capturedFetch = opts.fetch;
      return { modelId: id };
    };
  },
}));

vi.mock('@ai-sdk/google', () => ({
  createGoogleGenerativeAI: (opts: { fetch: typeof globalThis.fetch; baseURL?: string }) => {
    capturedGoogleBase = opts.baseURL;
    return (id: string) => {
      capturedChatId = id;
      capturedFetch = opts.fetch;
      return { modelId: id };
    };
  },
}));

import { modelRequest } from '../stores/app';
import { LlmHttpError } from './client';
import { defaultModelRequest, selectModelRequestPreset } from './model-request';
import { createProxyModel } from './provider';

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

describe('createProxyModel', () => {
  beforeEach(() => {
    proxyFetch.mockClear();
    capturedFetch = undefined;
    capturedChatId = undefined;
    capturedAnthropicHeaders = undefined;
    capturedGoogleBase = undefined;
    resetLlmSessionIdForTests();
    resetCachedPrefixForTests();
    modelRequest.set(defaultModelRequest());
    apiKeyTokenBalance.set(null);
  });

  it('uses empty chat model id for i-coder even if store has a stale modelId', async () => {
    await createProxyModel({
      ...createIcoderLiteBuiltinModel(),
      modelId: 'stale-model',
    });
    expect(capturedChatId).toBe('');
  });

  it('clears model in body and sets X-ICoder-Tariff for lite', async () => {
    await createProxyModel(
      {
        ...createIcoderLiteBuiltinModel(),
        modelId: 'stale-model',
      },
      'plan',
    );
    expect(capturedFetch).toBeTypeOf('function');

    await capturedFetch!('https://llm.i-coder.internal/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'stale-model',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      }),
    });

    expect(proxyFetch).toHaveBeenCalledTimes(1);
    const [proxyUrl, target, init] = proxyFetch.mock.calls[0] as [
      string,
      string,
      RequestInit,
    ];
    expect(proxyUrl).toMatch(/\/proxy$/);
    expect(target).toBe('https://llm.i-coder.internal/v1/chat/completions');
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: '',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    });
    const headers = new Headers(init.headers);
    expect(headers.get('X-ICoder-Tariff')).toBe('lite');
    expect(headers.get('X-ICoder-Mode')).toBe('plan');
    expect(headers.get(LLM_APP_TITLE_HEADER)).toBe(LLM_APP_TITLE);
    expect(init.credentials).toBe('include');
  });

  it('sends X-ICoder-Run-Id for an i-coder task', async () => {
    await createProxyModel(createIcoderLiteBuiltinModel(), 'agent', 'run-42');
    await capturedFetch!('https://llm.i-coder.internal/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: '', messages: [] }),
    });
    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    expect(new Headers(init.headers).get('X-ICoder-Run-Id')).toBe('run-42');
  });

  it('sets X-ICoder-Tariff pro for i-coder Pro', async () => {
    await createProxyModel(createIcoderProBuiltinModel());
    await capturedFetch!('https://llm.i-coder.internal/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'stale', messages: [] }),
    });
    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    expect(JSON.parse(String(init.body)).model).toBe('');
    expect(new Headers(init.headers).get('X-ICoder-Tariff')).toBe('pro');
    expect(new Headers(init.headers).get(LLM_APP_TITLE_HEADER)).toBe(LLM_APP_TITLE);
  });

  it('forwards Ask, Plan, and Agent modes through the same i-coder transport', async () => {
    for (const mode of ['ask', 'plan', 'agent'] satisfies ChatMode[]) {
      proxyFetch.mockClear();
      await createProxyModel(createIcoderLiteBuiltinModel(), mode);
      await capturedFetch!('https://llm.i-coder.internal/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: '', messages: [] }),
      });
      const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
      expect(new Headers(init.headers).get('X-ICoder-Mode')).toBe(mode);
    }
  });

  it('sends an i-coder image request without the sticky session', async () => {
    setCachedPrefixTokens(2300);
    await createProxyModel(createIcoderLiteBuiltinModel(), 'ask', 'run-img', undefined, undefined, {
      imageRequest: true,
    });
    proxyFetch.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await capturedFetch!('https://llm.i-coder.internal/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'stale', messages: [] }),
    });
    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get('X-ICoder-Need-Image')).toBe('1');
    expect(headers.get('X-ICoder-Tariff')).toBe('lite');
    expect(headers.get('X-ICoder-Mode')).toBe('ask');
    expect(headers.get('X-ICoder-Run-Id')).toBe('run-img');
    expect(headers.get('X-Session-ID')).toBeNull();
    expect(headers.get('X-ICoder-Cached-Prefix-Tokens')).toBeNull();
    expect(headers.get('X-ICoder-Thinking')).toBeNull();
    expect(headers.get('X-ICoder-Temperature')).toBeNull();
    expect(headers.get('X-ICoder-Request-Preset')).toBeNull();
    expect(headers.get('X-ICoder-Reasoning-Budget')).toBeNull();
    expect(isCachedPrefixSessionWarm()).toBe(false);
  });

  it('sends the cached prefix size for i-coder', async () => {
    setCachedPrefixTokens(2300);
    await createProxyModel(createIcoderLiteBuiltinModel(), 'agent');
    await capturedFetch!('https://llm.i-coder.internal/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: '', messages: [] }),
    });
    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    expect(new Headers(init.headers).get('X-ICoder-Cached-Prefix-Tokens')).toBe('2300');
  });

  it('omits the cached prefix header when the estimate is zero', async () => {
    await createProxyModel(createIcoderLiteBuiltinModel(), 'agent');
    await capturedFetch!('https://llm.i-coder.internal/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: '', messages: [] }),
    });
    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    expect(new Headers(init.headers).get('X-ICoder-Cached-Prefix-Tokens')).toBeNull();
  });

  it('marks the sticky session warm only after a forwarded response', async () => {
    await createProxyModel(createIcoderLiteBuiltinModel(), 'agent');
    proxyFetch.mockResolvedValueOnce(new Response('{}', { status: 402 }));
    await capturedFetch!('https://llm.i-coder.internal/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: '', messages: [] }),
    });
    expect(isCachedPrefixSessionWarm()).toBe(false);

    proxyFetch.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await capturedFetch!('https://llm.i-coder.internal/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: '', messages: [] }),
    });
    expect(isCachedPrefixSessionWarm()).toBe(true);
  });

  it('records the API-key balance from an i-coder gateway SSE chunk', async () => {
    await createProxyModel(openaiModel({ baseURL: 'http://localhost/api/v1', modelId: 'ai-sage/GigaChat3.5-432B-A28B' }));
    expect(capturedChatId).toBe('ai-sage/GigaChat3.5-432B-A28B');
    const sse =
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n' +
      'data: {"id":"chatcmpl-icoder","object":"chat.completion.chunk","choices":[{"delta":{},"finish_reason":"stop","index":0}],"balance_lite":1995615,"icoder_usage":{"billable_tokens":12,"prompt_tokens":11,"completion_tokens":1},"usage":{"prompt_tokens":11,"completion_tokens":1,"total_tokens":12}}\n\n' +
      'data: [DONE]\n\n';
    proxyFetch.mockResolvedValueOnce(
      new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );
    const res = await capturedFetch!('http://localhost/api/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'ai-sage/GigaChat3.5-432B-A28B', messages: [] }),
    });
    const text = await res.text();
    expect(get(apiKeyTokenBalance)).toBe(1995615);
    expect(text).not.toContain('balance_lite');
    expect(text).not.toContain('icoder_usage');
    expect(text).toContain('"usage"');
    expect(text).toContain('[DONE]');
    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    expect(JSON.parse(String(init.body)).model).toBe('ai-sage/GigaChat3.5-432B-A28B');
  });

  it('leaves a foreign OpenAI stream and its balance store untouched', async () => {
    await createProxyModel(openaiModel());
    const sse = 'data: {"choices":[{"delta":{}}],"balance_lite":5}\n\n';
    proxyFetch.mockResolvedValueOnce(
      new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );
    const res = await capturedFetch!('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-4o', messages: [] }),
    });
    expect(await res.text()).toContain('balance_lite');
    expect(get(apiKeyTokenBalance)).toBeNull();
  });

  it('does not clear model for non-icoder providers', async () => {
    setCachedPrefixTokens(2300);
    await createProxyModel(openaiModel());
    expect(capturedChatId).toBe('gpt-4o');

    await capturedFetch!('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-4o', messages: [] }),
    });

    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    expect(JSON.parse(String(init.body)).model).toBe('gpt-4o');
    expect(new Headers(init.headers).get('X-ICoder-Tariff')).toBeNull();
    expect(new Headers(init.headers).get('X-ICoder-Cached-Prefix-Tokens')).toBeNull();
    expect(new Headers(init.headers).get(LLM_APP_TITLE_HEADER)).toBe(LLM_APP_TITLE);
  });

  it('applies model headers and payload extras', async () => {
    await createProxyModel(
      openaiModel({
        headers: { 'X-Custom': 'v1', 'X-Key': 'Bearer {api_key}' },
        payload: { temperature: 0.2, model: 'hijack', messages: [] },
      }),
    );

    await capturedFetch!('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }], stream: true }),
    });

    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get('X-Custom')).toBe('v1');
    expect(headers.get('X-Key')).toBe('Bearer sk-test');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('gpt-4o');
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.stream).toBe(true);
    expect(body.temperature).toBe(0.4);
    expect(body.reasoning_effort).toBe('medium');
    expect(body.extra_body).toEqual({
      chat_template_kwargs: { enable_thinking: true },
      thinking_token_budget: 2048,
    });
    expect(headers.get('X-ICoder-Request-Preset')).toBeNull();
    expect(headers.get('X-ICoder-Thinking')).toBeNull();
    expect(headers.get('X-ICoder-Temperature')).toBeNull();
  });

  it('omits sampling fields when the BYOK body carries an image', async () => {
    modelRequest.set(selectModelRequestPreset(defaultModelRequest(), 'low'));
    await createProxyModel(
      openaiModel({
        payload: { temperature: 0.2, reasoning_effort: 'none', extra_body: { chat_template_kwargs: { enable_thinking: false } } },
      }),
    );
    await capturedFetch!('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        model: 'gpt-4o',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'что на картинке' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,aaaa', detail: 'high' } },
            ],
          },
        ],
      }),
    });
    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.temperature).toBeUndefined();
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.extra_body).toBeUndefined();
    expect(body.messages[0].content[1].type).toBe('image_url');
  });

  it('sends Codex sampling without extra_body', async () => {
    await createProxyModel(
      openaiModel({
        provider: 'codex',
        baseURL: 'http://127.0.0.1:10531/v1',
        modelId: 'gpt-5.4',
        apiKey: '',
      }),
    );
    await capturedFetch!('http://127.0.0.1:10531/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-5.4', messages: [], stream: true }),
    });
    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.temperature).toBeUndefined();
    expect(body.reasoning_effort).toBe('medium');
    expect(body.extra_body).toBeUndefined();
  });

  it('writes the expert preset into the BYOK body and omits the budget', async () => {
    modelRequest.set(selectModelRequestPreset(defaultModelRequest(), 'high'));
    await createProxyModel(openaiModel());
    await capturedFetch!('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-4o', messages: [], stream: true }),
    });
    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    const headers = new Headers(init.headers);
    expect(JSON.parse(String(init.body))).toMatchObject({
      temperature: 0.6,
      reasoning_effort: 'high',
      extra_body: { chat_template_kwargs: { enable_thinking: true } },
    });
    expect(JSON.parse(String(init.body)).extra_body.thinking_token_budget).toBeUndefined();
    expect(headers.get('X-ICoder-Thinking')).toBeNull();
    expect(headers.get('X-ICoder-Disable-Thinking')).toBeNull();
  });

  it('sends i-coder sampling as headers and leaves the JSON body alone', async () => {
    await createProxyModel(createIcoderLiteBuiltinModel(), 'agent');
    await capturedFetch!('https://llm.i-coder.internal/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'stale', messages: [], stream: true, temperature: 0.9 }),
    });
    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    const headers = new Headers(init.headers);
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('');
    expect(body.temperature).toBe(0.9);
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.extra_body).toBeUndefined();
    expect(headers.get('X-ICoder-Request-Preset')).toBe('medium');
    expect(headers.get('X-ICoder-Thinking')).toBe('1');
    expect(headers.get('X-ICoder-Temperature')).toBe('0.4');
    expect(headers.get('X-ICoder-Reasoning-Budget')).toBe('2048');
    expect(headers.get('X-ICoder-Disable-Thinking')).toBeNull();
  });

  it('uses redirect: manual and throws LlmHttpError on 302', async () => {
    proxyFetch.mockResolvedValueOnce(
      new Response('', {
        status: 302,
        headers: { Location: '/login' },
      }),
    );
    await createProxyModel(openaiModel());

    await expect(
      capturedFetch!('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: 'gpt-4o', messages: [] }),
      }),
    ).rejects.toBeInstanceOf(LlmHttpError);

    const [, , init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    expect(init.redirect).toBe('manual');
  });

  it('sends llama.cpp through the OpenAI chat client', async () => {
    await createProxyModel(
      openaiModel({
        provider: 'llamacpp',
        baseURL: 'http://localhost:8080/v1',
        modelId: 'model.gguf',
        apiKey: '',
      }),
    );
    expect(capturedChatId).toBe('model.gguf');
    await capturedFetch!('http://localhost:8080/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'model.gguf', messages: [], stream: true }),
    });
    const [, target, init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    expect(target).toBe('http://localhost:8080/v1/chat/completions');
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: 'model.gguf',
      temperature: 0.4,
      reasoning_effort: 'medium',
    });
  });

  it('rewrites an Anthropic body for thinking and sets the browser header', async () => {
    await createProxyModel(
      openaiModel({
        provider: 'anthropic',
        baseURL: 'https://api.anthropic.com/v1',
        modelId: 'claude-sonnet-4-5',
        apiKey: 'sk-ant',
      }),
    );
    expect(capturedChatId).toBe('claude-sonnet-4-5');
    expect(capturedAnthropicHeaders).toEqual({
      'anthropic-dangerous-direct-browser-access': 'true',
    });
    await capturedFetch!('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': 'sk-ant' },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5',
        messages: [],
        max_tokens: 4096,
        temperature: 1,
      }),
    });
    const [, target, init] = proxyFetch.mock.calls[0] as [string, string, RequestInit];
    expect(target).toBe('https://api.anthropic.com/v1/messages');
    expect(JSON.parse(String(init.body))).toMatchObject({
      thinking: { type: 'enabled', budget_tokens: 2048 },
      max_tokens: 6144,
    });
    expect(JSON.parse(String(init.body)).temperature).toBeUndefined();
    expect(JSON.parse(String(init.body)).reasoning_effort).toBeUndefined();
  });

  it('keeps autocomplete sampling when the chat preset is skipped', async () => {
    await createProxyModel(
      openaiModel({
        provider: 'anthropic',
        baseURL: 'https://api.anthropic.com/v1',
        modelId: 'claude-sonnet-4-5',
        apiKey: 'sk-ant',
      }),
      'ask',
      '',
      undefined,
      undefined,
      { skipModelRequest: true },
    );
    await capturedFetch!('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ max_tokens: 256, temperature: 0, messages: [] }),
    });
    expect(JSON.parse(String((proxyFetch.mock.calls[0] as [string, string, RequestInit])[2].body))).toEqual({
      max_tokens: 256,
      temperature: 0,
      messages: [],
    });
  });

  it('writes Gemini sampling into generationConfig', async () => {
    await createProxyModel(
      openaiModel({
        provider: 'gemini',
        baseURL: 'https://generativelanguage.googleapis.com/v1beta',
        modelId: 'gemini-2.5-flash',
        apiKey: 'gem-key',
      }),
    );
    expect(capturedChatId).toBe('gemini-2.5-flash');
    expect(capturedGoogleBase).toBe('https://generativelanguage.googleapis.com/v1beta');
    await capturedFetch!(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
      {
        method: 'POST',
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          generationConfig: { candidateCount: 1 },
        }),
      },
    );
    const body = JSON.parse(String((proxyFetch.mock.calls[0] as [string, string, RequestInit])[2].body));
    expect(body.temperature).toBeUndefined();
    expect(body.generationConfig).toEqual({
      candidateCount: 1,
      temperature: 0.4,
      thinkingConfig: { thinkingBudget: 2048 },
    });
  });

  it('strips Gemini sampling when the body carries an image', async () => {
    await createProxyModel(
      openaiModel({
        provider: 'gemini',
        baseURL: 'https://generativelanguage.googleapis.com/v1beta',
        modelId: 'gemini-2.5-flash',
        apiKey: 'gem-key',
      }),
    );
    await capturedFetch!('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
      method: 'POST',
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ inlineData: { mimeType: 'image/png', data: 'aaaa' } }],
          },
        ],
        generationConfig: { temperature: 0.4, thinkingConfig: { thinkingBudget: 2048 }, candidateCount: 1 },
      }),
    });
    const body = JSON.parse(String((proxyFetch.mock.calls[0] as [string, string, RequestInit])[2].body));
    expect(body.generationConfig).toEqual({ candidateCount: 1 });
    expect(body.contents[0].parts[0].inlineData.mimeType).toBe('image/png');
  });
});

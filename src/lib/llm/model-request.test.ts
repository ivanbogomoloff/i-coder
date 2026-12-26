import { describe, expect, it } from 'vitest';
import {
  applyModelRequestToInit,
  currentModelRequest,
  defaultModelRequest,
  geminiSupportsThinking,
  modelRequestHeaders,
  modelRequestPayload,
  normalizeModelRequest,
  selectModelRequestPreset,
  withActiveValues,
} from './model-request';

describe('model request settings', () => {
  it('defaults to the medium preset', () => {
    expect(currentModelRequest(defaultModelRequest())).toEqual({
      preset: 'medium',
      thinking: true,
      temperature: 0.4,
    });
  });

  it('keeps the selected preset when thinking is turned off', () => {
    const expert = selectModelRequestPreset(defaultModelRequest(), 'high');
    const next = withActiveValues(expert, { thinking: false, temperature: 0.6 });
    expect(currentModelRequest(next)).toEqual({
      preset: 'high',
      thinking: false,
      temperature: 0.6,
    });
    expect(currentModelRequest(selectModelRequestPreset(next, 'medium'))).toEqual({
      preset: 'medium',
      thinking: true,
      temperature: 0.4,
    });
  });

  it('stores a temperature change inside the current preset', () => {
    const next = withActiveValues(defaultModelRequest(), { thinking: true, temperature: 0.5 });
    expect(next.preset).toBe('medium');
    expect(next.presets.medium).toEqual({ thinking: true, temperature: 0.5 });
    expect(next.presets.low).toEqual({ thinking: false, temperature: 0.2 });
  });

  it('migrates a flat saved blob into the named preset', () => {
    expect(
      normalizeModelRequest({ preset: 'high', thinking: false, temperature: 0.5 }),
    ).toMatchObject({
      preset: 'high',
      presets: {
        high: { thinking: false, temperature: 0.5 },
        medium: { thinking: true, temperature: 0.4 },
      },
    });
    expect(normalizeModelRequest({ preset: null, thinking: true, temperature: 0.7 }).preset).toBe(
      'medium',
    );
    expect(normalizeModelRequest(null)).toEqual(defaultModelRequest());
  });

  it('sends thinking headers and omits a zero or expert budget', () => {
    expect(modelRequestHeaders(defaultModelRequest())).toEqual({
      'X-ICoder-Request-Preset': 'medium',
      'X-ICoder-Thinking': '1',
      'X-ICoder-Temperature': '0.4',
      'X-ICoder-Reasoning-Budget': '2048',
    });
    const expert = selectModelRequestPreset(defaultModelRequest(), 'high');
    expect(modelRequestHeaders(expert)).toEqual({
      'X-ICoder-Request-Preset': 'high',
      'X-ICoder-Thinking': '1',
      'X-ICoder-Temperature': '0.6',
    });
    const fastThinking = withActiveValues(selectModelRequestPreset(defaultModelRequest(), 'low'), {
      thinking: true,
      temperature: 0.2,
    });
    expect(modelRequestHeaders(fastThinking)['X-ICoder-Reasoning-Budget']).toBeUndefined();
    expect(modelRequestHeaders(withActiveValues(expert, { thinking: false, temperature: 0.6 }))).toEqual({
      'X-ICoder-Request-Preset': 'high',
      'X-ICoder-Thinking': '0',
      'X-ICoder-Temperature': '0.6',
    });
  });

  it('keeps i-coder sampling in headers and out of the JSON body', () => {
    const settings = withActiveValues(selectModelRequestPreset(defaultModelRequest(), 'low'), {
      thinking: false,
      temperature: 0.2,
    });
    const init = applyModelRequestToInit(
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'm', messages: [], stream: true, temperature: 0.9 }),
      },
      settings,
      { icoder: true },
    );
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'm',
      messages: [],
      stream: true,
      temperature: 0.9,
    });
    const headers = new Headers(init.headers);
    expect(headers.get('X-ICoder-Request-Preset')).toBe('low');
    expect(headers.get('X-ICoder-Thinking')).toBe('0');
    expect(headers.get('X-ICoder-Temperature')).toBe('0.2');
    expect(headers.get('X-ICoder-Reasoning-Budget')).toBeNull();
    expect(headers.get('X-ICoder-Disable-Thinking')).toBeNull();
  });

  it('writes BYOK sampling into the JSON body without i-coder headers', () => {
    const init = applyModelRequestToInit(
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'm', messages: [], stream: true, temperature: 0.9 }),
      },
      defaultModelRequest(),
    );
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'm',
      messages: [],
      stream: true,
      temperature: 0.4,
      reasoning_effort: 'medium',
      extra_body: {
        chat_template_kwargs: { enable_thinking: true },
        thinking_token_budget: 2048,
      },
    });
    expect(modelRequestPayload(selectModelRequestPreset(defaultModelRequest(), 'high'))).toEqual({
      temperature: 0.6,
      reasoning_effort: 'high',
      extra_body: { chat_template_kwargs: { enable_thinking: true } },
    });
    const headers = new Headers(init.headers);
    expect(headers.get('X-ICoder-Thinking')).toBeNull();
    expect(headers.get('X-ICoder-Temperature')).toBeNull();
  });

  it('writes Anthropic thinking without OpenAI sampling fields', () => {
    const init = applyModelRequestToInit(
      {
        method: 'POST',
        body: JSON.stringify({
          model: 'claude-sonnet-4-5',
          messages: [],
          max_tokens: 4096,
          temperature: 1,
          reasoning_effort: 'medium',
          extra_body: { chat_template_kwargs: { enable_thinking: true } },
        }),
      },
      defaultModelRequest(),
      { provider: 'anthropic', modelId: 'claude-sonnet-4-5' },
    );
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'claude-sonnet-4-5',
      messages: [],
      max_tokens: 6144,
      thinking: { type: 'enabled', budget_tokens: 2048 },
    });
  });

  it('writes Anthropic temperature when thinking is off', () => {
    const settings = withActiveValues(selectModelRequestPreset(defaultModelRequest(), 'low'), {
      thinking: false,
      temperature: 0.2,
    });
    const init = applyModelRequestToInit(
      {
        method: 'POST',
        body: JSON.stringify({
          max_tokens: 1024,
          thinking: { type: 'enabled', budget_tokens: 2048 },
        }),
      },
      settings,
      { provider: 'anthropic' },
    );
    expect(JSON.parse(String(init.body))).toEqual({
      max_tokens: 1024,
      temperature: 0.2,
    });
  });

  it('writes Gemini generationConfig and a thinking budget for Gemini 2.5', () => {
    expect(geminiSupportsThinking('gemini-2.5-flash')).toBe(true);
    expect(geminiSupportsThinking('gemini-2.0-flash')).toBe(false);
    const init = applyModelRequestToInit(
      {
        method: 'POST',
        body: JSON.stringify({
          contents: [],
          temperature: 0.9,
          reasoning_effort: 'medium',
          extra_body: { keep: false },
          generationConfig: { candidateCount: 1 },
        }),
      },
      defaultModelRequest(),
      { provider: 'gemini', modelId: 'gemini-2.5-flash' },
    );
    expect(JSON.parse(String(init.body))).toEqual({
      contents: [],
      generationConfig: {
        candidateCount: 1,
        temperature: 0.4,
        thinkingConfig: { thinkingBudget: 2048 },
      },
    });
  });

  it('leaves Gemini thinking unset when the model or the preset has no budget', () => {
    const expert = selectModelRequestPreset(defaultModelRequest(), 'high');
    const expertBody = JSON.parse(
      String(
        applyModelRequestToInit(
          { method: 'POST', body: JSON.stringify({ contents: [] }) },
          expert,
          { provider: 'gemini', modelId: 'gemini-2.5-pro' },
        ).body,
      ),
    );
    expect(expertBody.generationConfig).toEqual({ temperature: 0.6 });
    const flash = JSON.parse(
      String(
        applyModelRequestToInit(
          { method: 'POST', body: JSON.stringify({ contents: [] }) },
          defaultModelRequest(),
          { provider: 'gemini', modelId: 'gemini-2.0-flash' },
        ).body,
      ),
    );
    expect(flash.generationConfig).toEqual({ temperature: 0.4 });
  });

  it('writes Codex effort without temperature or extra_body', () => {
    const init = applyModelRequestToInit(
      {
        method: 'POST',
        body: JSON.stringify({
          model: 'gpt-5.4',
          messages: [],
          stream: true,
          temperature: 0.9,
          extra_body: { chat_template_kwargs: { enable_thinking: true } },
          reasoning_effort: 'none',
        }),
      },
      defaultModelRequest(),
      { provider: 'codex', modelId: 'gpt-5.4' },
    );
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-5.4',
      messages: [],
      stream: true,
      reasoning_effort: 'medium',
    });
  });

  it('omits Codex reasoning_effort when thinking is off', () => {
    const settings = withActiveValues(selectModelRequestPreset(defaultModelRequest(), 'low'), {
      thinking: false,
      temperature: 0.2,
    });
    const init = applyModelRequestToInit(
      {
        method: 'POST',
        body: JSON.stringify({
          model: 'gpt-5.4',
          messages: [],
          temperature: 0.9,
          reasoning_effort: 'none',
          extra_body: { chat_template_kwargs: { enable_thinking: false } },
        }),
      },
      settings,
      { provider: 'codex', modelId: 'gpt-5.4' },
    );
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-5.4',
      messages: [],
    });
  });

  it('keeps llama.cpp on the OpenAI sampling body', () => {
    const init = applyModelRequestToInit(
      { method: 'POST', body: JSON.stringify({ model: 'local', messages: [] }) },
      defaultModelRequest(),
      { provider: 'llamacpp', modelId: 'local' },
    );
    expect(JSON.parse(String(init.body))).toMatchObject({
      temperature: 0.4,
      reasoning_effort: 'medium',
    });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import {
  rewriteIcoderSSELine,
  setStreamPhaseListener,
  tapIcoderBalanceStream,
  thinkingSupported,
} from './icoder-stream';

afterEach(() => {
  setStreamPhaseListener(null);
  thinkingSupported.set(null);
});

describe('rewriteIcoderSSELine', () => {
  it('strips balance_lite and reports it', () => {
    const onBalance = vi.fn();
    const out = rewriteIcoderSSELine(
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"balance_lite":123}',
      onBalance,
    );
    expect(onBalance).toHaveBeenCalledWith({ balanceLite: 123 });
    expect(out).toContain('"finish_reason":"stop"');
    expect(out).not.toContain('balance_lite');
  });

  it('strips balance_pro', () => {
    const onBalance = vi.fn();
    const out = rewriteIcoderSSELine(
      'data: {"choices":[{"delta":{}}],"balance_pro":9}',
      onBalance,
    );
    expect(onBalance).toHaveBeenCalledWith({ balancePro: 9 });
    expect(out).not.toContain('balance_pro');
  });

  it('leaves content lines unchanged', () => {
    const onBalance = vi.fn();
    const line = 'data: {"choices":[{"delta":{"content":"hi"}}]}';
    expect(rewriteIcoderSSELine(line, onBalance)).toBe(line);
    expect(onBalance).not.toHaveBeenCalled();
  });

  it('drops phase events and notifies listeners', () => {
    const onBalance = vi.fn();
    const onPhase = vi.fn();
    setStreamPhaseListener(onPhase);
    const out = rewriteIcoderSSELine(
      'data: {"type":"phase","phase":"thinking","message":"Анализ задачи..."}',
      onBalance,
      onPhase,
    );
    expect(out).toBeNull();
    expect(onPhase).toHaveBeenCalledWith({
      phase: 'thinking',
      message: 'Анализ задачи...',
      tokens: undefined,
    });
    expect(onBalance).not.toHaveBeenCalled();
  });

  it('records thinking_supported and strips it from the forwarded line', () => {
    const onBalance = vi.fn();
    const out = rewriteIcoderSSELine(
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"mr_id":7,"thinking_supported":false}',
      onBalance,
    );
    expect(get(thinkingSupported)).toBe(false);
    expect(onBalance).not.toHaveBeenCalled();
    expect(out).toContain('"mr_id":7');
    expect(out).not.toContain('thinking_supported');

    rewriteIcoderSSELine(
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"thinking_supported":true}',
      onBalance,
    );
    expect(get(thinkingSupported)).toBe(true);
  });

  it('strips icoder_usage and reports the billed call', () => {
    const onUsage = vi.fn();
    const out = rewriteIcoderSSELine(
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"icoder_usage":{"prompt_tokens":100,"completion_tokens":5,"precached_prompt_tokens":80,"reasoning_tokens":2,"billable_tokens":65}}',
      vi.fn(),
      undefined,
      onUsage,
    );
    expect(onUsage).toHaveBeenCalledWith({
      promptTokens: 100,
      completionTokens: 5,
      precachedTokens: 80,
      reasoningTokens: 2,
      billableTokens: 65,
    });
    expect(out).toContain('"finish_reason":"stop"');
    expect(out).not.toContain('icoder_usage');
    expect(out).not.toContain('prompt_tokens');
  });

  it('forwards reasoning phase tokens', () => {
    const onPhase = vi.fn();
    const out = rewriteIcoderSSELine(
      'data: {"type":"phase","phase":"reasoning","message":"Рассуждение модели...","tokens":42}',
      vi.fn(),
      onPhase,
    );
    expect(out).toBeNull();
    expect(onPhase).toHaveBeenCalledWith({
      phase: 'reasoning',
      message: 'Рассуждение модели...',
      tokens: 42,
    });
  });
});

describe('tapIcoderBalanceStream', () => {
  it('rewrites SSE body and forwards balance', async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"a"}}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"balance_lite":50}\n\n' +
      'data: [DONE]\n\n';
    const res = new Response(sse, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
    const onBalance = vi.fn();
    const tapped = tapIcoderBalanceStream(res, onBalance);
    const text = await tapped.text();
    expect(onBalance).toHaveBeenCalledWith({ balanceLite: 50 });
    expect(text).toContain('"content":"a"');
    expect(text).not.toContain('balance_lite');
    expect(text).toContain('[DONE]');
  });

  it('strips phase events from the forwarded body', async () => {
    const sse =
      'data: {"type":"phase","phase":"thinking","message":"Анализ задачи..."}\n\n' +
      'data: {"type":"phase","phase":"generating","message":"Формирование ответа...","tokens":3}\n\n' +
      'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n' +
      'data: [DONE]\n\n';
    const onPhase = vi.fn();
    const res = new Response(sse, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
    const tapped = tapIcoderBalanceStream(res, vi.fn(), onPhase);
    const text = await tapped.text();
    expect(text).not.toContain('"type":"phase"');
    expect(text).toContain('"content":"hello"');
    expect(onPhase).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'thinking' }),
    );
    expect(onPhase).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'generating', tokens: 3 }),
    );
    // Stream end clears phase.
    expect(onPhase).toHaveBeenLastCalledWith(null);
  });

  it('drains phase-only chunks until final content and DONE arrive', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      'data: {"type":"phase","phase":"thinking","message":"Анализ задачи..."}\n\n',
      'data: {"type":"phase","phase":"generating","message":"Формирование ответа...","tokens":4}\n\n',
      'data: {"type":"phase","phase":"generating","message":"Формирование ответа...","tokens":51}\n\n',
      'data: {"choices":[{"delta":{"content":"final answer"},"finish_reason":null,"index":0}]}\n\n',
      'data: {"balance_lite":42,"choices":[{"delta":{},"finish_reason":"stop","index":0}]}\n\n',
      'data: [DONE]\n\n',
    ];
    let index = 0;
    const raw = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index < chunks.length) {
          controller.enqueue(encoder.encode(chunks[index++]));
        } else {
          controller.close();
        }
      },
    });
    const onBalance = vi.fn();
    const onPhase = vi.fn();
    const res = new Response(raw, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });

    const text = await tapIcoderBalanceStream(res, onBalance, onPhase).text();

    expect(text).toContain('"content":"final answer"');
    expect(text).toContain('"finish_reason":"stop"');
    expect(text).toContain('[DONE]');
    expect(text).not.toContain('"type":"phase"');
    expect(onBalance).toHaveBeenCalledWith({ balanceLite: 42 });
    expect(onPhase).toHaveBeenLastCalledWith(null);
  });

  it('strips icoder_usage from a JSON vision response', async () => {
    const res = new Response(
      JSON.stringify({
        choices: [{ message: { content: 'кнопка' } }],
        balance_pro: 900,
        icoder_usage: {
          prompt_tokens: 20,
          completion_tokens: 4,
          precached_prompt_tokens: 0,
          reasoning_tokens: 1,
          billable_tokens: 24,
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
    const onBalance = vi.fn();
    const onUsage = vi.fn();
    const text = await tapIcoderBalanceStream(res, onBalance, undefined, onUsage).text();
    expect(onBalance).toHaveBeenCalledWith({ balancePro: 900 });
    expect(onUsage).toHaveBeenCalledWith({
      promptTokens: 20,
      completionTokens: 4,
      precachedTokens: 0,
      reasoningTokens: 1,
      billableTokens: 24,
    });
    expect(text).toContain('кнопка');
    expect(text).not.toContain('icoder_usage');
    expect(text).not.toContain('balance_pro');
  });
});

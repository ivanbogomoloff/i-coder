import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  consumeAssistantStream,
  createStreamStep,
} from './consume-assistant-stream';

async function* chunks(parts: string[]): AsyncGenerator<string> {
  for (const p of parts) {
    yield p;
  }
}

describe('createStreamStep', () => {
  it('propagates parent abort', () => {
    const parent = new AbortController();
    const step = createStreamStep(parent.signal);
    expect(step.signal.aborted).toBe(false);
    parent.abort();
    expect(step.signal.aborted).toBe(true);
    step.dispose();
  });

});

describe('consumeAssistantStream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns full text on normal end', async () => {
    const parent = new AbortController();
    const step = createStreamStep(parent.signal);
    const seen: string[] = [];
    const result = await consumeAssistantStream({
      textStream: chunks(['a', 'b', 'c']),
      response: Promise.resolve(null),
      step,
      parentSignal: parent.signal,
      onText: (t) => seen.push(t),
    });
    expect(result).toEqual({
      text: 'abc',
      userAborted: false,
    });
    expect(seen).toEqual(['a', 'ab', 'abc']);
    step.dispose();
  });

  it('does not time out while waiting indefinitely for more stream data', async () => {
    const parent = new AbortController();
    const step = createStreamStep(parent.signal);

    async function* hangAfterFirst(): AsyncGenerator<string> {
      yield 'hello';
      await new Promise<void>(() => {});
    }

    const promise = consumeAssistantStream({
      textStream: hangAfterFirst(),
      response: Promise.resolve(null),
      step,
      parentSignal: parent.signal,
    });

    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(step.signal.aborted).toBe(false);

    parent.abort();
    const result = await promise;
    expect(result.text).toBe('hello');
    expect(result.userAborted).toBe(true);
    step.dispose();
  });

  it('does not time out while waiting indefinitely for the first chunk', async () => {
    const parent = new AbortController();
    const step = createStreamStep(parent.signal);

    async function* hangForever(): AsyncGenerator<string> {
      await new Promise<void>(() => {});
      yield 'never';
    }

    const promise = consumeAssistantStream({
      textStream: hangForever(),
      response: Promise.resolve(null),
      step,
      parentSignal: parent.signal,
    });

    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(step.signal.aborted).toBe(false);

    parent.abort();
    const result = await promise;
    expect(result.text).toBe('');
    expect(result.userAborted).toBe(true);
    step.dispose();
  });

  it('stops the step when shouldStop matches without aborting the parent run', async () => {
    const parent = new AbortController();
    const step = createStreamStep(parent.signal);

    async function* more(): AsyncGenerator<string> {
      yield '<run_command command="ls"/>\n';
      yield '<tool_response>fake</tool_response>';
      yield '<run_command command="pwd"/>';
    }

    const result = await consumeAssistantStream({
      textStream: more(),
      response: Promise.resolve(null),
      step,
      parentSignal: parent.signal,
      shouldStop: (full) => full.includes('<tool_response'),
    });
    expect(result.userAborted).toBe(false);
    expect(result.text).toContain('<tool_response>');
    expect(result.text).not.toContain('pwd');
    expect(step.signal.aborted).toBe(true);
    expect(parent.signal.aborted).toBe(false);
    step.dispose();
  });

  it('user abort sets userAborted', async () => {
    const parent = new AbortController();
    const step = createStreamStep(parent.signal);

    async function* hang(): AsyncGenerator<string> {
      yield 'x';
      await new Promise<void>(() => {});
    }

    const promise = consumeAssistantStream({
      textStream: hang(),
      response: Promise.resolve(null),
      step,
      parentSignal: parent.signal,
    });

    // Let the first chunk be consumed, then hang on the next read.
    await Promise.resolve();
    await Promise.resolve();
    parent.abort();
    const result = await promise;
    expect(result.text).toBe('x');
    expect(result.userAborted).toBe(true);
    step.dispose();
  });
});

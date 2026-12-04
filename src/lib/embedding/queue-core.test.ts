import { describe, expect, it, vi } from 'vitest';
import {
  backoffMs,
  classifyError,
  coalesce,
  createDebouncer,
  createIndexScheduler,
  HttpError,
  type IndexResult,
  type Timers,
} from './queue-core';

/** Fake clock: timers fire only when `advance` moves time past their deadline. */
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    set(fn, ms) {
      const id = nextId++;
      tasks.set(id, { at: now + ms, fn });
      return id;
    },
    clear(handle) {
      tasks.delete(handle as number);
    },
  };
  // Lets chained promise callbacks in the scheduler run between timer firings.
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  return {
    timers,
    now: () => now,
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        let nextId2: number | null = null;
        let nextAt = Infinity;
        for (const [id, task] of tasks) {
          if (task.at <= target && task.at < nextAt) {
            nextAt = task.at;
            nextId2 = id;
          }
        }
        if (nextId2 === null) break;
        const task = tasks.get(nextId2)!;
        tasks.delete(nextId2);
        now = task.at;
        task.fn();
        await settle();
      }
      now = target;
      await settle();
    },
    pendingCount: () => tasks.size,
  };
}

describe('coalesce', () => {
  it('keeps the last value per path', () => {
    const pending = new Map<string, number>();
    coalesce(pending, 'a.ts', 1);
    coalesce(pending, 'a.ts', 2);
    coalesce(pending, 'b.ts', 3);
    expect([...pending.entries()]).toEqual([
      ['a.ts', 2],
      ['b.ts', 3],
    ]);
  });
});

describe('createDebouncer', () => {
  it('restarts the timer on each schedule and fires once', async () => {
    const clock = fakeClock();
    const fn = vi.fn();
    const debounce = createDebouncer(1500, clock.timers, fn);

    debounce.schedule();
    await clock.advance(1000);
    debounce.schedule();
    await clock.advance(1000);
    expect(fn).not.toHaveBeenCalled();

    await clock.advance(500);
    expect(fn).toHaveBeenCalledTimes(1);

    await clock.advance(5000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('cancel drops the pending call', async () => {
    const clock = fakeClock();
    const fn = vi.fn();
    const debounce = createDebouncer(100, clock.timers, fn);
    debounce.schedule();
    debounce.cancel();
    await clock.advance(1000);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('backoffMs', () => {
  it('grows exponentially from 2 s and is capped at 60 s', () => {
    const noJitter = () => 0;
    expect(backoffMs(1, undefined, noJitter)).toBe(2000);
    expect(backoffMs(2, undefined, noJitter)).toBe(4000);
    expect(backoffMs(3, undefined, noJitter)).toBe(8000);
    expect(backoffMs(20, undefined, noJitter)).toBe(60_000);
  });

  it('treats retry_after_sec as a floor', () => {
    const noJitter = () => 0;
    expect(backoffMs(1, 10, noJitter)).toBe(10_000);
    expect(backoffMs(4, 1, noJitter)).toBe(16_000);
  });

  it('adds up to 500 ms of jitter', () => {
    expect(backoffMs(1, undefined, () => 0.5)).toBe(2250);
    expect(backoffMs(1, undefined, () => 0.999)).toBeLessThan(2500);
  });
});

describe('classifyError', () => {
  it('retries 408, 429, 503, 504 and network errors', () => {
    expect(classifyError(408)).toBe('retry');
    expect(classifyError(429)).toBe('retry');
    expect(classifyError(503)).toBe('retry');
    expect(classifyError(504)).toBe('retry');
    expect(classifyError(null)).toBe('retry');
    expect(classifyError(500)).toBe('retry');
  });

  it('drops other client errors', () => {
    expect(classifyError(400)).toBe('drop');
    expect(classifyError(401)).toBe('drop');
    expect(classifyError(404)).toBe('drop');
    expect(classifyError(413)).toBe('drop');
  });

  it('pauses on 402 instead of dropping the file', () => {
    expect(classifyError(402)).toBe('pause');
  });
});

describe('HttpError', () => {
  it('keeps the error code from the JSON body', () => {
    const error = new HttpError(402, 'no balance', undefined, 'insufficient_tokens');
    expect(error.status).toBe(402);
    expect(error.code).toBe('insufficient_tokens');
  });
});

type Chunk = { text: string };

function makeScheduler(
  clock: ReturnType<typeof fakeClock>,
  overrides: Partial<Parameters<typeof createIndexScheduler<Chunk>>[0]> = {},
) {
  const emitted: IndexResult<Chunk>[] = [];
  const embed = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0])));
  const scheduler = createIndexScheduler<Chunk>({
    debounceMs: 1500,
    batchSize: 64,
    batchChars: 900_000,
    maxAttempts: 3,
    timers: clock.timers,
    now: clock.now,
    rand: () => 0,
    prepare: async (_path, text) => ({
      digest: `d:${text}`,
      chunks: [{ text }],
    }),
    embed,
    emit: (result) => emitted.push(result),
    ...overrides,
  });
  return { scheduler, emitted, embed };
}

describe('createIndexScheduler', () => {
  it('waits for the debounce, then sends one request per path with the last text', async () => {
    const clock = fakeClock();
    const { scheduler, emitted, embed } = makeScheduler(clock);

    scheduler.enqueue([{ path: 'a.ts', text: 'v1', seq: 1 }]);
    await clock.advance(1000);
    scheduler.enqueue([{ path: 'a.ts', text: 'v2', seq: 2 }]);
    await clock.advance(1499);
    expect(embed).not.toHaveBeenCalled();

    await clock.advance(1);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledWith(['v2']);
    expect(emitted).toEqual([
      {
        status: 'ok',
        seq: 2,
        path: 'a.ts',
        digest: 'd:v2',
        chunks: [{ text: 'v2', vector: new Float32Array([1, 0]) }],
      },
    ]);
  });

  it('packs chunks of several files into batches of at most 64', async () => {
    const clock = fakeClock();
    const { scheduler, embed } = makeScheduler(clock);
    const items = Array.from({ length: 130 }, (_, i) => ({ path: `f${i}.ts`, text: `t${i}`, seq: i + 1 }));

    scheduler.enqueue(items);
    await clock.advance(1500);

    expect(embed.mock.calls.map((call) => call[0].length)).toEqual([64, 64, 2]);
  });

  it('splits a batch by character budget', async () => {
    const clock = fakeClock();
    const { scheduler, embed } = makeScheduler(clock, { batchChars: 10 });
    const big = 'x'.repeat(6);

    scheduler.enqueue([
      { path: 'a.ts', text: big, seq: 1 },
      { path: 'b.ts', text: big, seq: 2 },
    ]);
    await clock.advance(1500);

    expect(embed).toHaveBeenCalledTimes(2);
  });

  it('retries a 429 after the server hint and does not drop the file', async () => {
    const clock = fakeClock();
    const { scheduler, emitted, embed } = makeScheduler(clock);
    embed.mockRejectedValueOnce(new HttpError(429, 'rate limited', 2));

    scheduler.enqueue([{ path: 'a.ts', text: 'v1', seq: 1 }]);
    await clock.advance(1500);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(emitted).toEqual([]);

    await clock.advance(1999);
    expect(embed).toHaveBeenCalledTimes(1);

    await clock.advance(1);
    expect(embed).toHaveBeenCalledTimes(2);
    expect(emitted[0]).toMatchObject({ status: 'ok', path: 'a.ts', seq: 1 });
  });

  it('drops a non-retriable 4xx with a permanent failure and no retry', async () => {
    const clock = fakeClock();
    const { scheduler, emitted, embed } = makeScheduler(clock);
    embed.mockRejectedValueOnce(new HttpError(400, 'bad request'));

    scheduler.enqueue([{ path: 'a.ts', text: 'v1', seq: 1 }]);
    await clock.advance(1500);
    await clock.advance(120_000);

    expect(embed).toHaveBeenCalledTimes(1);
    expect(emitted).toEqual([
      { status: 'failed', seq: 1, path: 'a.ts', permanent: true, message: 'bad request' },
    ]);
  });

  it('pauses on 402: every file comes back non-permanent with the code, nothing is retried', async () => {
    const clock = fakeClock();
    const { scheduler, emitted, embed } = makeScheduler(clock);
    embed.mockRejectedValueOnce(new HttpError(402, 'no tokens', undefined, 'insufficient_tokens'));

    scheduler.enqueue([
      { path: 'a.ts', text: 'v1', seq: 1 },
      { path: 'b.ts', text: 'v2', seq: 2 },
    ]);
    await clock.advance(1500);
    await clock.advance(600_000);

    expect(embed).toHaveBeenCalledTimes(1);
    expect(emitted).toEqual([
      { status: 'failed', seq: 1, path: 'a.ts', permanent: false, message: 'no tokens', code: 'insufficient_tokens' },
      { status: 'failed', seq: 2, path: 'b.ts', permanent: false, message: 'no tokens', code: 'insufficient_tokens' },
    ]);
    expect(scheduler.pending()).toBe(0);
  });

  it('gives up after maxAttempts retryable failures', async () => {
    const clock = fakeClock();
    const { scheduler, emitted, embed } = makeScheduler(clock, { maxAttempts: 2 });
    embed.mockRejectedValue(new HttpError(503, 'upstream busy'));

    scheduler.enqueue([{ path: 'a.ts', text: 'v1', seq: 1 }]);
    await clock.advance(1500);
    await clock.advance(60_000);

    expect(emitted).toEqual([
      { status: 'failed', seq: 1, path: 'a.ts', permanent: false, message: 'upstream busy' },
    ]);
  });

  it('reports unchanged content without calling the embedder', async () => {
    const clock = fakeClock();
    const { scheduler, emitted, embed } = makeScheduler(clock);

    scheduler.enqueue([{ path: 'a.ts', text: 'same', seq: 3, knownDigest: 'd:same' }]);
    await clock.advance(1500);

    expect(embed).not.toHaveBeenCalled();
    expect(emitted).toEqual([{ status: 'unchanged', seq: 3, path: 'a.ts' }]);
  });

  it('cancelled paths are never sent', async () => {
    const clock = fakeClock();
    const { scheduler, emitted, embed } = makeScheduler(clock);

    scheduler.enqueue([
      { path: 'a.ts', text: 'a', seq: 1 },
      { path: 'b.ts', text: 'b', seq: 2 },
    ]);
    scheduler.cancel(['a.ts']);
    await clock.advance(1500);

    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledWith(['b']);
    expect(emitted.map((r) => r.path)).toEqual(['b.ts']);
    expect(scheduler.pending()).toBe(0);
  });
});

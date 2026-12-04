/**
 * Per-path mutex for agent file mutations.
 * Tasks for one normalized path run one after another. Different paths do not wait.
 */

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

/** Slash-separated path without a leading `./` or a trailing slash. */
export function normalizeFileQueueKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

const tails = new Map<string, Promise<void>>();

function enqueue(key: string): { turn: Promise<void>; release: () => void } {
  const prev = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const settledPrev = prev.then(
    () => undefined,
    () => undefined,
  );
  const tail = settledPrev.then(() => gate).then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, tail);
  void tail.finally(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return { turn: settledPrev, release };
}

async function withKey<T>(key: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const { turn, release } = enqueue(key);
  try {
    await turn;
    if (signal?.aborted) throw abortError();
    return await work();
  } finally {
    release();
  }
}

/** Run `work` while holding every path, acquired in sorted order. */
export function withFileQueues<T>(
  paths: string[],
  work: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const keys = [...new Set(paths.map(normalizeFileQueueKey).filter((key) => key.length > 0))].sort();
  const run = (index: number): Promise<T> => {
    if (index >= keys.length) return work();
    return withKey(keys[index], () => run(index + 1), signal);
  };
  return run(0);
}

/** Run `work` only after earlier tasks for the same file have finished. */
export function withFileQueue<T>(
  path: string,
  work: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return withFileQueues([path], work, signal);
}

/**
 * Pure queue logic for the embedding worker: coalescing, debounce, retry policy
 * and a batching scheduler. No DOM, IDB or fetch here, so it is unit-testable
 * with a fake clock.
 */

export type Timers = {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
};

/**
 * Failed HTTP call. `status` is null for network-level failures. `code` is the
 * `error.code` from a JSON error body, e.g. `insufficient_tokens`.
 */
export class HttpError extends Error {
  readonly status: number | null;
  readonly retryAfterSec: number | undefined;
  readonly code: string | undefined;

  constructor(status: number | null, message: string, retryAfterSec?: number, code?: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.retryAfterSec = retryAfterSec;
    this.code = code;
  }
}

/** Code the server sends with 402 when the i-coder balance is empty. */
export const INSUFFICIENT_TOKENS_CODE = 'insufficient_tokens';

/** Last value per path wins. */
export function coalesce<T>(pending: Map<string, T>, path: string, value: T): void {
  pending.set(path, value);
}

/** Restarts the timer on every `schedule()`; `fn` runs once after the quiet period. */
export function createDebouncer(ms: number, timers: Timers, fn: () => void) {
  let handle: unknown = null;
  return {
    schedule(): void {
      if (handle !== null) timers.clear(handle);
      handle = timers.set(() => {
        handle = null;
        fn();
      }, ms);
    },
    cancel(): void {
      if (handle !== null) {
        timers.clear(handle);
        handle = null;
      }
    },
  };
}

/**
 * Exponential backoff with jitter. The server hint (`retry_after_sec`) is a floor.
 * attempt 1 → 2 s, attempt 2 → 4 s, … capped at 60 s (before the hint and jitter).
 */
export function backoffMs(attempt: number, retryAfterSec: number | undefined, rand: () => number): number {
  const exponential = Math.min(60_000, 2 ** attempt * 1000);
  const serverHint = Math.max(0, retryAfterSec ?? 0) * 1000;
  return Math.max(serverHint, exponential) + rand() * 500;
}

/**
 * `pause`: 402 (empty balance). Nothing is dropped and nothing is retried on a timer;
 * the queue waits until the main thread resumes it.
 */
export type FailureKind = 'retry' | 'drop' | 'pause';

/** 408 / 429 / 503 / 504 and network errors are retried; 402 pauses; other 4xx are dropped. */
export function classifyError(status: number | null): FailureKind {
  if (status === null) return 'retry';
  if (status === 402) return 'pause';
  if (status === 408 || status === 429 || status === 503 || status === 504) return 'retry';
  if (status >= 400 && status < 500) return 'drop';
  return 'retry';
}

export function toFailure(error: unknown): {
  status: number | null;
  retryAfterSec?: number;
  message: string;
  code?: string;
} {
  if (error instanceof HttpError) {
    return { status: error.status, retryAfterSec: error.retryAfterSec, message: error.message, code: error.code };
  }
  return { status: null, message: error instanceof Error ? error.message : String(error) };
}

export type IndexItem = {
  path: string;
  text: string;
  /** Monotonic id from the main thread; results with an older seq are ignored there. */
  seq: number;
  /** Digest already stored for this path; equal digest means nothing to embed. */
  knownDigest?: string;
};

export type IndexResult<C> =
  | { status: 'ok'; seq: number; path: string; digest: string; chunks: Array<C & { vector: Float32Array }> }
  | { status: 'unchanged'; seq: number; path: string }
  | { status: 'failed'; seq: number; path: string; permanent: boolean; message: string; code?: string };

export type IndexStatus = { pending: number; inFlight: boolean; retryInMs: number };

export type SchedulerDeps<C extends { text: string }> = {
  debounceMs: number;
  batchSize: number;
  batchChars: number;
  /** Consecutive retryable failures of one file before it is handed back to the main thread. */
  maxAttempts: number;
  timers: Timers;
  now: () => number;
  rand: () => number;
  prepare: (path: string, text: string) => Promise<{ digest: string; chunks: C[] }>;
  embed: (texts: string[]) => Promise<Float32Array[]>;
  emit: (result: IndexResult<C>) => void;
  onStatus?: (status: IndexStatus) => void;
};

type Prepared<C> = { digest: string; chunks: C[]; vectors: Array<Float32Array | undefined> };
type Entry<C> = { item: IndexItem; attempts: number; nextAt: number; prepared?: Prepared<C> };
type Work<C> = { entry: Entry<C>; index: number };

/**
 * Batches file reindex jobs. Enqueue coalesces by path and restarts a global
 * debounce. A round prepares ready files, packs missing chunks into batches
 * (across files), and runs them one by one. A retryable failure blocks the whole
 * queue until the backoff expires, so a 429 is not hammered with more requests.
 */
export function createIndexScheduler<C extends { text: string }>(deps: SchedulerDeps<C>) {
  const entries = new Map<string, Entry<C>>();
  let running = false;
  let blockedUntil = 0;
  let retryHandle: unknown = null;

  const debounce = createDebouncer(deps.debounceMs, deps.timers, () => void drain());

  function isCurrent(entry: Entry<C>): boolean {
    return entries.get(entry.item.path) === entry;
  }

  function finish(entry: Entry<C>, result: IndexResult<C>): void {
    entries.delete(entry.item.path);
    deps.emit(result);
  }

  function emitStatus(): void {
    const now = deps.now();
    let next = Infinity;
    for (const entry of entries.values()) {
      if (entry.nextAt > now && entry.nextAt < next) next = entry.nextAt;
    }
    deps.onStatus?.({
      pending: entries.size,
      inFlight: running,
      retryInMs: next === Infinity ? 0 : next - now,
    });
  }

  function armRetry(): void {
    if (retryHandle !== null) {
      deps.timers.clear(retryHandle);
      retryHandle = null;
    }
    const now = deps.now();
    let next = Infinity;
    for (const entry of entries.values()) {
      if (entry.nextAt > now && entry.nextAt < next) next = entry.nextAt;
    }
    if (next === Infinity) return;
    retryHandle = deps.timers.set(() => {
      retryHandle = null;
      void drain();
    }, next - now);
  }

  function uniqueEntries(work: Array<Work<C>>): Entry<C>[] {
    return [...new Set(work.map((w) => w.entry))];
  }

  function planBatches(work: Array<Work<C>>): Array<Array<Work<C>>> {
    const out: Array<Array<Work<C>>> = [];
    let current: Array<Work<C>> = [];
    let chars = 0;
    for (const item of work) {
      const length = item.entry.prepared!.chunks[item.index].text.length;
      if (current.length && (current.length >= deps.batchSize || chars + length > deps.batchChars)) {
        out.push(current);
        current = [];
        chars = 0;
      }
      current.push(item);
      chars += length;
    }
    if (current.length) out.push(current);
    return out;
  }

  function completeIfReady(entry: Entry<C>): void {
    const prepared = entry.prepared;
    if (!prepared || !isCurrent(entry)) return;
    if (prepared.vectors.some((vector) => vector === undefined)) return;
    finish(entry, {
      status: 'ok',
      seq: entry.item.seq,
      path: entry.item.path,
      digest: prepared.digest,
      chunks: prepared.chunks.map((chunk, index) => ({ ...chunk, vector: prepared.vectors[index]! })),
    });
  }

  /** Returns true when the entry still has chunks to embed. */
  async function prepareEntry(entry: Entry<C>): Promise<boolean> {
    if (entry.prepared) return true;
    let prepared: { digest: string; chunks: C[] };
    try {
      prepared = await deps.prepare(entry.item.path, entry.item.text);
    } catch (error) {
      if (isCurrent(entry)) {
        finish(entry, {
          status: 'failed',
          seq: entry.item.seq,
          path: entry.item.path,
          permanent: true,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return false;
    }
    if (!isCurrent(entry)) return false;
    if (entry.item.knownDigest !== undefined && prepared.digest === entry.item.knownDigest) {
      finish(entry, { status: 'unchanged', seq: entry.item.seq, path: entry.item.path });
      return false;
    }
    if (!prepared.chunks.length) {
      finish(entry, {
        status: 'ok',
        seq: entry.item.seq,
        path: entry.item.path,
        digest: prepared.digest,
        chunks: [],
      });
      return false;
    }
    entry.prepared = {
      digest: prepared.digest,
      chunks: prepared.chunks,
      // fill(): holes in a sparse array are skipped by forEach/some and would never be embedded.
      vectors: new Array<Float32Array | undefined>(prepared.chunks.length).fill(undefined),
    };
    return true;
  }

  /** Returns true when the round was blocked by a retryable failure. */
  async function round(ready: Array<Entry<C>>): Promise<boolean> {
    const active: Array<Entry<C>> = [];
    for (const entry of ready) {
      if (!isCurrent(entry)) continue;
      if (await prepareEntry(entry)) active.push(entry);
    }

    const work: Array<Work<C>> = [];
    for (const entry of active) {
      if (!entry.prepared) continue;
      entry.prepared.vectors.forEach((vector, index) => {
        if (vector === undefined) work.push({ entry, index });
      });
    }

    for (const batch of planBatches(work)) {
      if (!batch.some((item) => isCurrent(item.entry))) continue;
      let vectors: Float32Array[];
      try {
        vectors = await deps.embed(batch.map((item) => item.entry.prepared!.chunks[item.index].text));
        if (vectors.length !== batch.length) throw new Error('embedding count mismatch');
      } catch (error) {
        const failure = toFailure(error);
        const affected = uniqueEntries(batch).filter(isCurrent);
        const kind = classifyError(failure.status);
        if (kind === 'pause') {
          // Empty balance: stop the whole queue. Every pending file goes back as a
          // non-permanent failure, so the main thread keeps its records for a later resume.
          for (const entry of [...entries.values()]) {
            finish(entry, {
              status: 'failed',
              seq: entry.item.seq,
              path: entry.item.path,
              permanent: false,
              message: failure.message,
              code: failure.code,
            });
          }
          return true;
        }
        if (kind === 'drop') {
          for (const entry of affected) {
            finish(entry, {
              status: 'failed',
              seq: entry.item.seq,
              path: entry.item.path,
              permanent: true,
              message: failure.message,
            });
          }
          continue;
        }
        let worstAttempt = 0;
        for (const entry of affected) {
          entry.attempts += 1;
          if (entry.attempts >= deps.maxAttempts) {
            finish(entry, {
              status: 'failed',
              seq: entry.item.seq,
              path: entry.item.path,
              permanent: false,
              message: failure.message,
            });
          } else {
            worstAttempt = Math.max(worstAttempt, entry.attempts);
          }
        }
        if (worstAttempt === 0) continue;
        blockedUntil = deps.now() + backoffMs(worstAttempt, failure.retryAfterSec, deps.rand);
        for (const entry of entries.values()) entry.nextAt = Math.max(entry.nextAt, blockedUntil);
        return true;
      }

      batch.forEach((item, index) => {
        if (item.entry.prepared && isCurrent(item.entry)) {
          item.entry.prepared.vectors[item.index] = vectors[index];
        }
      });
      for (const entry of uniqueEntries(batch)) completeIfReady(entry);
    }
    return false;
  }

  async function drain(): Promise<void> {
    if (running) return;
    running = true;
    emitStatus();
    try {
      for (;;) {
        const now = deps.now();
        const ready = [...entries.values()].filter((entry) => entry.nextAt <= now);
        if (!ready.length) break;
        if (await round(ready)) break;
      }
    } finally {
      running = false;
      armRetry();
      emitStatus();
    }
  }

  return {
    enqueue(items: IndexItem[]): void {
      const now = deps.now();
      const nextAt = blockedUntil > now ? blockedUntil : 0;
      for (const item of items) {
        coalesce(entries, item.path, { item, attempts: 0, nextAt });
      }
      debounce.schedule();
      emitStatus();
    },
    cancel(paths: string[] | 'all'): void {
      if (paths === 'all') entries.clear();
      else for (const path of paths) entries.delete(path);
      emitStatus();
    },
    pending(): number {
      return entries.size;
    },
  };
}

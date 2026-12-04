import { get, writable } from 'svelte/store';

export type SearchIndexPhase = 'idle' | 'running' | 'paused' | 'done';

export type SearchIndexStatus = {
  phase: SearchIndexPhase;
  /** Files read into the search index during the current run. */
  indexed: number;
  /** Directory entries listed during the current run. */
  scanned: number;
  /** Workspace-relative folder the walk is in now (`''` is the root). */
  current: string | null;
};

const IDLE: SearchIndexStatus = { phase: 'idle', indexed: 0, scanned: 0, current: null };

/** Background search indexing state for the header indicator. */
export const searchIndexStatus = writable<SearchIndexStatus>(IDLE);

let paused = false;
/** Bumped on reset so walks that finish after a reset do not touch the new run. */
let epoch = 0;
let activeJobs = 0;
let waiters: Array<() => void> = [];

export type SearchIndexJob = { epoch: number };

/** Registers a background walk (project search or tree-sitter). Pair with `endSearchIndexJob`. */
export function beginSearchIndexJob(): SearchIndexJob {
  const job: SearchIndexJob = { epoch };
  if (activeJobs === 0) {
    searchIndexStatus.set({ phase: paused ? 'paused' : 'running', indexed: 0, scanned: 0, current: null });
  }
  activeJobs += 1;
  return job;
}

export function endSearchIndexJob(job: SearchIndexJob): void {
  if (job.epoch !== epoch) return;
  activeJobs = Math.max(0, activeJobs - 1);
  if (activeJobs === 0) {
    searchIndexStatus.update((s) => ({ ...s, phase: 'done', current: null }));
  }
}

/** Pauses running walks. No-op when nothing is running. The partial index stays searchable. */
export function pauseSearchIndexing(): void {
  if (paused || activeJobs === 0) return;
  paused = true;
  searchIndexStatus.update((s) => ({ ...s, phase: 'paused' }));
}

/** Continues paused walks from where they stopped. */
export function resumeSearchIndexing(): void {
  if (!paused) return;
  paused = false;
  searchIndexStatus.update((s) => ({ ...s, phase: activeJobs > 0 ? 'running' : 'done' }));
  releaseWaiters();
}

export function toggleSearchIndexing(): void {
  if (paused) resumeSearchIndexing();
  else pauseSearchIndexing();
}

export function isSearchIndexingPaused(): boolean {
  return paused;
}

/** Walks call this before each listing and file read. Resolves when not paused. */
export async function waitIfPaused(): Promise<void> {
  while (paused) {
    await new Promise<void>((resolve) => {
      waiters.push(resolve);
    });
  }
}

export function countIndexed(): void {
  searchIndexStatus.update((s) => ({ ...s, indexed: s.indexed + 1 }));
}

export function countScanned(): void {
  searchIndexStatus.update((s) => ({ ...s, scanned: s.scanned + 1 }));
}

export function setSearchIndexCurrent(relDir: string): void {
  const current = relDir || '';
  if (get(searchIndexStatus).current === current) return;
  searchIndexStatus.update((s) => ({ ...s, current }));
}

/** Clears pause and status. Used when the project is closed or search is turned off. */
export function resetSearchIndexControl(): void {
  epoch += 1;
  activeJobs = 0;
  paused = false;
  releaseWaiters();
  searchIndexStatus.set(IDLE);
}

function releaseWaiters(): void {
  const list = waiters;
  waiters = [];
  for (const resolve of list) resolve();
}

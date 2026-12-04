import { tr } from '../i18n';

/** Cancels an in-flight project open without logging or touching IndexedDB. */

let epoch = 0;
let active = 0;
let depth = 0;

export class ProjectOpenCancelled extends Error {
  constructor() {
    super(tr('lib.fs.openCancelled'));
    this.name = 'ProjectOpenCancelled';
  }
}

export function isProjectOpenCancelled(error: unknown): boolean {
  return error instanceof ProjectOpenCancelled;
}

export function currentOpenEpoch(): number {
  return epoch;
}

/** Outermost open bumps the epoch. Nested opens share it so one cancel stops the whole chain. */
export function beginProjectOpen(): number {
  if (depth === 0) {
    epoch += 1;
    active = epoch;
  }
  depth += 1;
  return active;
}

export function endProjectOpen(token: number): void {
  if (token !== active || token !== epoch) return;
  depth = Math.max(0, depth - 1);
}

/** Invalidates every in-flight open. Does not touch IndexedDB. */
export function cancelOpenEpoch(): number {
  epoch += 1;
  depth = 0;
  return epoch;
}

export function checkpoint(token: number): void {
  if (token !== epoch) throw new ProjectOpenCancelled();
}

/** Run a step, then stop if the open was cancelled while it was in flight. */
export async function openStep<T>(token: number, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } finally {
    checkpoint(token);
  }
}

export function resetOpenEpochForTests(): void {
  epoch = 0;
  active = 0;
  depth = 0;
}

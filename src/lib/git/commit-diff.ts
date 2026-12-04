import { writable } from 'svelte/store';
import type { GitFileStat } from './backend';
import type { CompareStat } from './compare-model';
import { commitDiffTabId } from './commit-diff-id';

type CommitDiffSnapshot = {
  key: string;
  files: GitFileStat[];
  baseOid: string;
  headOid: string;
  collapseByDefault: boolean;
  loading: boolean;
  error: string;
};

/** Снимок diff одного коммита. Живёт, пока открыта его вкладка. */
export type CommitDiffSession = {
  oid: string;
  parent: string | null;
  label: string;
  snapshot: CommitDiffSnapshot | null;
  stats: Record<string, CompareStat>;
  open: Record<string, boolean>;
  reveal: { path: string; nonce: number } | null;
  treeReveal: { path: string; nonce: number } | null;
};

export const commitDiffs = writable<Record<string, CommitDiffSession>>({});

const loadTokens = new Map<string, number>();
let revealNonce = 0;

export function commitDiffLabel(oid: string, message: string): string {
  const subject = message.split('\n')[0]?.trim() || oid.slice(0, 7);
  return `${oid.slice(0, 7)} ${subject}`;
}

export function upsertCommitSession(entry: {
  oid: string;
  parent: string | null;
  message: string;
}): void {
  const label = commitDiffLabel(entry.oid, entry.message);
  commitDiffs.update((cur) => {
    const prev = cur[entry.oid];
    if (prev) return { ...cur, [entry.oid]: { ...prev, parent: entry.parent, label } };
    return {
      ...cur,
      [entry.oid]: {
        oid: entry.oid,
        parent: entry.parent,
        label,
        snapshot: null,
        stats: {},
        open: {},
        reveal: null,
        treeReveal: null,
      },
    };
  });
}

export function patchCommitDiff(oid: string, patch: Partial<CommitDiffSession>): void {
  commitDiffs.update((cur) => {
    const prev = cur[oid];
    if (!prev) return cur;
    return { ...cur, [oid]: { ...prev, ...patch } };
  });
}

export function nextCommitLoadToken(oid: string): number {
  const token = (loadTokens.get(oid) ?? 0) + 1;
  loadTokens.set(oid, token);
  return token;
}

export function commitLoadCurrent(oid: string): number {
  return loadTokens.get(oid) ?? 0;
}

function invalidate(oid: string) {
  loadTokens.set(oid, (loadTokens.get(oid) ?? 0) + 1);
}

export function setCommitDiffOpen(oid: string, path: string, open: boolean): void {
  commitDiffs.update((cur) => {
    const prev = cur[oid];
    if (!prev) return cur;
    return { ...cur, [oid]: { ...prev, open: { ...prev.open, [path]: open } } };
  });
}

export function revealCommitDiffInTree(oid: string, path: string): void {
  patchCommitDiff(oid, { treeReveal: { path, nonce: ++revealNonce } });
}

/** Из дерева: раскрыть файл и прокрутить к нему. */
export function revealCommitDiffFile(oid: string, path: string): void {
  commitDiffs.update((cur) => {
    const prev = cur[oid];
    if (!prev) return cur;
    return {
      ...cur,
      [oid]: {
        ...prev,
        open: { ...prev.open, [path]: true },
        reveal: { path, nonce: ++revealNonce },
      },
    };
  });
}

export function retainCommitDiffs(openIds: ReadonlySet<string>): void {
  commitDiffs.update((cur) => {
    let changed = false;
    const next: Record<string, CommitDiffSession> = {};
    for (const [oid, session] of Object.entries(cur)) {
      if (!openIds.has(commitDiffTabId(oid))) {
        changed = true;
        invalidate(oid);
        continue;
      }
      next[oid] = session;
    }
    return changed ? next : cur;
  });
}

export function clearCommitDiffs(): void {
  for (const oid of loadTokens.keys()) invalidate(oid);
  commitDiffs.set({});
}

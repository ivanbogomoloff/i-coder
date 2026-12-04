import { get } from 'svelte/store';

/** Before/after text of one file in one agent turn. In memory only. */
export type AgentTurnDiff = {
  before: string;
  after: string;
};

type OpKind = 'created' | 'edited' | 'renamed';

type ReviewOp = {
  turnId: string;
  kind: OpKind;
  /** Path at the time of the edit or create. */
  path: string;
  /** Current path. Follows renames in the same turn so later edits merge. */
  displayPath: string;
  baseline: string;
  after: string;
};

let ops: ReviewOp[] = [];

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function resetAgentReview() {
  ops = [];
}

function contentOp(turnId: string, path: string): ReviewOp | null {
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    if (op.turnId !== turnId || (op.kind !== 'created' && op.kind !== 'edited')) continue;
    if (op.displayPath === path || op.path === path) return op;
  }
  return null;
}

export function recordAgentCreate(turnId: string, path: string, content: string) {
  if (!turnId || !path) return;
  const after = normalizeNewlines(content);
  const own = contentOp(turnId, path);
  if (own) {
    own.after = after;
    return;
  }
  ops.push({
    turnId,
    kind: 'created',
    path,
    displayPath: path,
    baseline: '',
    after,
  });
}

export function recordAgentEdit(turnId: string, path: string, before: string, after: string) {
  if (!turnId || !path) return;
  const baseline = normalizeNewlines(before);
  const next = normalizeNewlines(after);
  if (baseline === next) return;
  const own = contentOp(turnId, path);
  if (own) {
    own.after = next;
    return;
  }
  ops.push({
    turnId,
    kind: 'edited',
    path,
    displayPath: path,
    baseline,
    after: next,
  });
}

/** Renames do not have their own diff. They keep earlier edits of this turn on the new path. */
export function recordAgentRename(turnId: string, from: string, to: string) {
  if (!turnId || !from || !to || from === to) return;
  for (const op of ops) {
    if (op.turnId === turnId && op.displayPath === from) op.displayPath = to;
  }
  ops.push({
    turnId,
    kind: 'renamed',
    path: to,
    displayPath: to,
    baseline: '',
    after: '',
  });
}

/**
 * Merged text of this turn: the first baseline and the last result.
 * A file created in the turn has an empty left side.
 * Null when this turn did not write the file, or after a reload.
 */
export function agentTurnDiff(turnId: string, path: string): AgentTurnDiff | null {
  if (!turnId || !path) return null;
  const matches = ops.filter(
    (op) =>
      op.turnId === turnId &&
      (op.kind === 'created' || op.kind === 'edited') &&
      (op.path === path || op.displayPath === path),
  );
  if (!matches.length) return null;
  const first = matches[0];
  const last = matches[matches.length - 1];
  return {
    before: first.kind === 'created' ? '' : first.baseline,
    after: last.after,
  };
}

void import('../fs/store')
  .then((mod) => {
    const store = mod.fsStore;
    if (!store || typeof store.subscribe !== 'function') return;
    let current = get(store);
    store.subscribe((fs) => {
      if (Object.is(fs, current)) return;
      current = fs;
      resetAgentReview();
    });
  })
  .catch(() => undefined);

import { get, writable } from 'svelte/store';
import { isDbTab, isDdlTab } from '../db/tab';
import { isCompareTab } from '../git/compare-id';
import { commitDiffOid, isCommitDiffTab } from '../git/commit-diff-id';
import { isCommitSearchTab } from '../git/commit-search-id';
import { isReferencesTab } from '../lsp/references-id';
import { isFolderSearchTab } from '../search/folder-search-tab';
import { diffTabFilePath, isDiffTab } from '../git/diff-id';
import {
  getFocusedTab,
  isPlanTab,
  isSettingsTab,
  openFileTab,
  openFiles,
  openFolderTab,
  openSettingsTab,
  showTab,
} from '../fs/editor';
import { folderTabPath, isFolderTab } from '../fs/folder-tab';
import { ui } from '../stores/app';
import { revealEditorLine } from './reveal';

export const JUMP_HISTORY_LIMIT = 30;

export type JumpLocation = {
  path: string;
  line: number;
  column: number;
  /**
   * Placeholder written when a tab is focused before its caret is known.
   * A later jump from that file replaces the slot instead of stacking a line-1 step.
   * Back to an open tab with this flag keeps the editor scroll.
   */
  implicit?: boolean;
};

/** One visited tab. `id` stays put when older entries fall off the limit. */
export type JumpEntry = JumpLocation & { id: number };

export type JumpStack = {
  entries: JumpEntry[];
  index: number;
  /** Next id to assign. Starts at 1 so a missing browser state is not an entry. */
  nextId: number;
};

export type JumpHistoryView = {
  length: number;
  index: number;
};

export const jumpHistory = writable<JumpHistoryView>({ length: 0, index: -1 });

export function emptyJumpStack(): JumpStack {
  return { entries: [], index: -1, nextId: 1 };
}

function same(a: JumpLocation, b: JumpLocation): boolean {
  return a.path === b.path && a.line === b.line && a.column === b.column;
}

function copy(loc: JumpLocation): JumpLocation {
  return {
    path: loc.path,
    line: loc.line,
    column: loc.column,
    ...(loc.implicit ? { implicit: true } : {}),
  };
}

function withId(loc: JumpLocation, id: number): JumpEntry {
  return { ...copy(loc), id };
}

/** Push a jump. A new jump drops the forward tail. The oldest entries fall off past the limit. */
export function pushJump(stack: JumpStack, from: JumpLocation, to: JumpLocation): JumpStack {
  if (same(from, to)) return stack;
  const entries = stack.index >= 0 ? stack.entries.slice(0, stack.index + 1) : [];
  let nextId = stack.nextId;
  const last = entries[entries.length - 1];
  // A tab focus with no caret yet leaves line 1. The first real jump from that file
  // replaces the slot and keeps its id, so back does not stop on the top of the file.
  if (last?.implicit && last.path === from.path) {
    entries[entries.length - 1] = withId(from, last.id);
  } else if (!last || !same(last, from)) {
    entries.push(withId(from, nextId));
    nextId += 1;
  }
  entries.push(withId(to, nextId));
  nextId += 1;
  const kept = entries.length > JUMP_HISTORY_LIMIT ? entries.slice(entries.length - JUMP_HISTORY_LIMIT) : entries;
  return { entries: kept, index: kept.length - 1, nextId };
}

/**
 * Move back or forward. The caret at the moment of leaving replaces the current slot,
 * so a later step in the other direction returns to that caret. The slot keeps its id.
 */
export function moveJump(stack: JumpStack, dir: -1 | 1, caret: JumpLocation | null): JumpStack | null {
  return moveJumpTo(stack, stack.index + dir, caret);
}

/** Land on a stack slot. The caret being left replaces the current slot. */
export function moveJumpTo(stack: JumpStack, index: number, caret: JumpLocation | null): JumpStack | null {
  if (stack.index < 0 || index < 0 || index >= stack.entries.length || index === stack.index) return null;
  const entries = stack.entries.slice();
  const current = entries[stack.index];
  if (caret && current && caret.path === current.path) {
    entries[stack.index] = withId(caret, current.id);
  }
  return { entries, index, nextId: stack.nextId };
}

/**
 * Ids to push after a successful jump.
 * The first jump records the origin and the destination; later jumps record only new entries.
 */
export function historyEntriesForJump(prev: JumpStack, next: JumpStack): number[] {
  if (next.index < 0 || next === prev) return [];
  const prevIds = new Set(prev.entries.map((entry) => entry.id));
  return next.entries.filter((entry) => !prevIds.has(entry.id)).map((entry) => entry.id);
}

export type PopJumpAction =
  | { action: 'ignore' }
  | { action: 'stay' }
  | { action: 'move'; index: number };

function readBrowserJumpId(state: unknown): number | null {
  if (!state || typeof state !== 'object') return null;
  const id = (state as { icoderJump?: unknown }).icoderJump;
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null;
}

/** What a browser popstate should do. An empty stack never moves files or history. */
export function popJumpAction(stack: JumpStack, state: unknown): PopJumpAction {
  if (stack.entries.length === 0) return { action: 'ignore' };
  const id = readBrowserJumpId(state);
  if (id == null) return { action: 'stay' };
  const index = stack.entries.findIndex((entry) => entry.id === id);
  if (index < 0) return { action: 'stay' };
  if (index === stack.index) return { action: 'ignore' };
  return { action: 'move', index };
}

/** Step that puts the browser back on the jump entry it just left. */
export function historyUndoStep(previous: unknown, landed: unknown): -1 | 1 {
  const prev = readBrowserJumpId(previous);
  const next = readBrowserJumpId(landed);
  if (prev != null && next != null && next > prev) return -1;
  return 1;
}

/**
 * Record a focused-tab change.
 * The first tab is only remembered. The same path already at the top (a definition jump
 * that then opens the file) is not written again. Applying back/forward only moves the cursor.
 */
export function acceptTabChange(
  applying: boolean,
  stack: JumpStack,
  previous: string | null,
  next: string | null,
  locationFor: (path: string) => JumpLocation,
): { stack: JumpStack; previous: string | null } {
  if (applying) return { stack, previous: next };
  if (!next || next === previous) return { stack, previous: next ?? previous };
  if (!previous) return { stack, previous: next };
  const top = stack.index >= 0 ? stack.entries[stack.index] : undefined;
  if (top && top.path === next) return { stack, previous: next };
  return { stack: pushJump(stack, locationFor(previous), locationFor(next)), previous: next };
}

let stack = emptyJumpStack();
let caret: JumpLocation | null = null;
const lastCaret = new Map<string, JumpLocation>();
let trackedTab: string | null = null;
let applyingBrowser = false;
let browserState: unknown = null;
let undoPop = false;

function publish() {
  jumpHistory.set({ length: stack.entries.length, index: stack.index });
}

export function noteCaret(loc: JumpLocation | null) {
  caret = loc ? copy(loc) : null;
  if (loc) lastCaret.set(loc.path, copy(loc));
}

export function currentCaret(): JumpLocation | null {
  return caret ? copy(caret) : null;
}

/**
 * Where to put `path` in the stack.
 * The live caret wins. Otherwise the stack top, so a definition jump is not replaced
 * by an older remembered line before the new editor reports its selection.
 */
function locationFor(path: string): JumpLocation {
  if (caret?.path === path) return copy(caret);
  const top = stack.index >= 0 ? stack.entries[stack.index] : undefined;
  if (top?.path === path) return copy(top);
  const known = lastCaret.get(path);
  if (known) return copy(known);
  return { path, line: 1, column: 0, implicit: true };
}

function pushBrowserJump(id: number) {
  const state = { icoderJump: id };
  history.pushState(state, '');
  browserState = state;
}

function applyStack(next: JumpStack) {
  const prev = stack;
  if (next === prev) return;
  stack = next;
  publish();
  if (applyingBrowser || typeof history === 'undefined') return;
  for (const id of historyEntriesForJump(prev, next)) pushBrowserJump(id);
}

export function recordJump(from: JumpLocation, to: JumpLocation) {
  lastCaret.set(from.path, copy(from));
  lastCaret.set(to.path, copy(to));
  applyStack(pushJump(stack, from, to));
}

function rememberTab(next: string | null) {
  const result = acceptTabChange(applyingBrowser, stack, trackedTab, next, locationFor);
  trackedTab = result.previous;
  applyStack(result.stack);
}

/** The history cursor is here, even when the tab itself could not be opened again. */
function landed(loc: JumpLocation) {
  trackedTab = loc.path;
  noteCaret(loc);
}

async function show(loc: JumpLocation) {
  const path = loc.path;
  if (isFolderTab(path)) {
    const dir = folderTabPath(path);
    if (dir) openFolderTab(dir);
    landed({ path, line: 1, column: 0 });
    return;
  }
  if (isSettingsTab(path)) {
    openSettingsTab();
    landed({ path, line: 1, column: 0 });
    return;
  }
  if (isPlanTab(path) || isDbTab(path) || isDdlTab(path)) {
    showTab(path);
    landed({ path, line: 1, column: 0 });
    return;
  }
  if (isCompareTab(path)) {
    const { compareMode } = await import('../git/compare');
    if (get(compareMode)) showTab(path);
    landed({ path, line: 1, column: 0 });
    return;
  }
  if (isCommitDiffTab(path)) {
    const { commitDiffs } = await import('../git/commit-diff');
    const oid = commitDiffOid(path);
    if (oid && get(commitDiffs)[oid]) showTab(path);
    landed({ path, line: 1, column: 0 });
    return;
  }
  if (isCommitSearchTab(path) || isReferencesTab(path) || isFolderSearchTab(path)) {
    showTab(path);
    landed({ path, line: 1, column: 0 });
    return;
  }
  if (isDiffTab(path)) {
    const file = diffTabFilePath(path);
    const { diffDocument } = await import('../git/diff-tab');
    if (diffDocument(path)) {
      showTab(path);
      landed({ path, line: 1, column: 0 });
      return;
    }
    if (!file) {
      landed({ path, line: 1, column: 0 });
      return;
    }
    const fileLoc = { path: file, line: loc.line > 0 ? loc.line : 1, column: loc.column };
    revealEditorLine(fileLoc.path, fileLoc.line, fileLoc.line, fileLoc.column, undefined, {
      preserveVisible: true,
    });
    await openFileTab(fileLoc.path);
    landed(fileLoc);
    return;
  }
  if (loc.implicit && get(openFiles).some((file) => file.path === path)) {
    await openFileTab(path);
    landed(loc);
    return;
  }
  revealEditorLine(path, loc.line, loc.line, loc.column, undefined, { preserveVisible: true });
  await openFileTab(path);
  landed(loc);
}

async function applyJumpIndex(index: number) {
  const next = moveJumpTo(stack, index, caret);
  if (!next) return;
  applyingBrowser = true;
  try {
    stack = next;
    publish();
    const loc = stack.entries[stack.index];
    if (loc) await show(loc);
  } finally {
    applyingBrowser = false;
  }
}

function stepBrowser(dir: -1 | 1) {
  if (!moveJump(stack, dir, caret)) return;
  if (typeof history === 'undefined') return;
  if (dir < 0) history.back();
  else history.forward();
}

export function goBack(): Promise<void> {
  stepBrowser(-1);
  return Promise.resolve();
}

export function goForward(): Promise<void> {
  stepBrowser(1);
  return Promise.resolve();
}

/** Browser back/forward follows the jump stack. An empty stack leaves the event alone. */
export function attachJumpBrowserNavigation(): () => void {
  if (typeof window === 'undefined') return () => {};
  browserState = history.state;
  const onPop = (event: PopStateEvent) => {
    if (undoPop) {
      undoPop = false;
      browserState = event.state;
      return;
    }
    const decision = popJumpAction(stack, event.state);
    const previous = browserState;
    browserState = event.state;
    if (decision.action === 'ignore') return;
    if (decision.action === 'stay') {
      undoPop = true;
      history.go(historyUndoStep(previous, event.state));
      return;
    }
    void applyJumpIndex(decision.index);
  };
  window.addEventListener('popstate', onPop);
  return () => window.removeEventListener('popstate', onPop);
}

/** Every focused-tab change joins the same back/forward stack as definition jumps. */
export function attachTabHistory(): () => void {
  const unsubscribe = ui.subscribe((state) => {
    rememberTab(getFocusedTab(state));
  });
  return unsubscribe;
}

export function clearJumpHistory() {
  stack = emptyJumpStack();
  lastCaret.clear();
  caret = null;
  trackedTab = getFocusedTab();
  publish();
}

import { get, writable } from 'svelte/store';
import { normalizeModelRequest } from '../llm/model-request';
import { modelRequest } from '../stores/app';
import {
  activeChatSessionId,
  chatSessions,
  createReviewSession,
  removeReviewSession,
  type ReviewThreadAnchor,
} from '../stores/chat-sessions';
import { createId, type ModelRequestSettings } from '../types';

export type ReviewSide = 'old' | 'new';

/** One comment card. `sessionId` appears after the first message is sent. */
export type ReviewCard = {
  id: string;
  path: string;
  side: ReviewSide;
  /** First line of the selection. Orphan checks use this line. */
  line: number;
  /** Last line of the selection. Equal to `line` for a single line. */
  endLine: number;
  lineText: string;
  /** Unsent composer text. Kept across diff refresh. */
  text: string;
  /** Request settings edited before the first send. Not the right-panel chat. */
  request: ModelRequestSettings;
  sessionId: string | null;
  createdAt: number;
};

/** Right-click target in a compare diff. CompareView draws the menu. */
export type ReviewContextMenuState = {
  x: number;
  y: number;
  path: string;
  side: ReviewSide;
  line: number;
  endLine: number;
  /** Text stored on the thread. */
  lineText: string;
  /** Clipboard text: the selection when there is one, otherwise the line. */
  copyText: string;
  /** The click landed inside a non-empty selection. A bare line click is not a selection. */
  selected: boolean;
  /** Unfold collapsed context so the card can sit under the range. */
  reveal: () => void;
};

type ReviewState = { cards: ReviewCard[] };

type LineCount = { old: number | null; new: number | null };

const emptyState = (): ReviewState => ({ cards: [] });

export const reviewState = writable<ReviewState>(emptyState());
/** Bumps when cards are added or removed. Not on each keystroke or first send. */
export const reviewLayoutVersion = writable(0);
/** Bumps when diff decorations should be rebuilt. */
export const reviewDecorVersion = writable(0);
export const reviewLineCounts = writable<Record<string, LineCount>>({});
export const reviewFocus = writable<{ id: string; nonce: number } | null>(null);
export const reviewContextMenu = writable<ReviewContextMenuState | null>(null);

export function reviewRangeEnd(anchor: { line: number; endLine?: number }): number {
  const end = anchor.endLine ?? anchor.line;
  return end < anchor.line ? anchor.line : end;
}

/** `app.ts:5` for one line, `app.ts L123:321` for a range. */
export function reviewAnchorLabel(path: string, line: number, endLine?: number): string {
  const end = reviewRangeEnd({ line, endLine });
  if (end > line) return `${path} L${line}:${end}`;
  return `${path}:${line}`;
}

function draftRequest(): ModelRequestSettings {
  const activeId = get(activeChatSessionId);
  const active = get(chatSessions).find((session) => session.id === activeId && !session.reviewThread);
  return normalizeModelRequest(active?.request ?? get(modelRequest));
}

const heights = new Map<string, number>();

function bumpDecor() {
  reviewDecorVersion.update((n) => n + 1);
}

function bumpLayout() {
  reviewLayoutVersion.update((n) => n + 1);
  bumpDecor();
}

function sameAnchor(card: ReviewCard, anchor: { path: string; side: ReviewSide; line: number; endLine?: number }): boolean {
  return (
    card.path === anchor.path &&
    card.side === anchor.side &&
    card.line === anchor.line &&
    reviewRangeEnd(card) === reviewRangeEnd(anchor)
  );
}

/**
 * `files` null means the snapshot is not ready: keep the card on its line.
 * A null line count means that side's text is not loaded yet.
 */
export function placeReviewAnchor(
  anchor: { path: string; line: number; side: ReviewSide },
  files: ReadonlySet<string> | null,
  counts: LineCount | undefined,
): 'line' | 'orphan' {
  if (!files) return 'line';
  if (!files.has(anchor.path)) return 'orphan';
  const count = anchor.side === 'old' ? counts?.old : counts?.new;
  if (count == null) return 'line';
  if (anchor.line < 1 || anchor.line > count) return 'orphan';
  return 'line';
}

export function placedReviewCards(
  files: ReadonlySet<string> | null,
  counts: Record<string, LineCount>,
  state: ReviewState = get(reviewState),
): { line: ReviewCard[]; orphan: ReviewCard[] } {
  const line: ReviewCard[] = [];
  const orphan: ReviewCard[] = [];
  for (const card of state.cards) {
    const place = placeReviewAnchor(card, files, counts[card.path]);
    if (place === 'orphan') orphan.push(card);
    else line.push(card);
  }
  return { line, orphan };
}

export function reviewCardHeight(id: string): number {
  return heights.get(id) ?? 0;
}

export function setReviewCardHeight(id: string, height: number) {
  const next = height > 0 ? height : 0;
  const prev = heights.get(id) ?? 0;
  if (prev === next) return;
  if (next === 0) heights.delete(id);
  else heights.set(id, next);
  bumpDecor();
}

export function reportReviewLines(path: string, side: ReviewSide, count: number | null) {
  let changed = false;
  reviewLineCounts.update((cur) => {
    const prev = cur[path] ?? { old: null, new: null };
    if (prev[side] === count) return cur;
    changed = true;
    return { ...cur, [path]: { ...prev, [side]: count } };
  });
  if (changed) bumpDecor();
}

/** Opens a composer on the line or range. An empty composer on the same anchor is focused again. */
export function openReviewDraft(anchor: Omit<ReviewThreadAnchor, 'endLine'> & { endLine?: number }): string {
  const endLine = reviewRangeEnd(anchor);
  const normalized = { ...anchor, endLine };
  const existing = get(reviewState).cards.find((card) => !card.sessionId && sameAnchor(card, normalized));
  if (existing) {
    reviewFocus.set({ id: existing.id, nonce: Date.now() });
    return existing.id;
  }
  const card: ReviewCard = {
    id: createId(),
    path: anchor.path,
    side: anchor.side,
    line: anchor.line,
    endLine,
    lineText: anchor.lineText,
    text: '',
    request: draftRequest(),
    sessionId: null,
    createdAt: Date.now(),
  };
  reviewState.update((cur) => ({ cards: [...cur.cards, card] }));
  reviewFocus.set({ id: card.id, nonce: Date.now() });
  bumpLayout();
  return card.id;
}

export function setReviewCardText(id: string, text: string) {
  reviewState.update((cur) => ({
    cards: cur.cards.map((card) => (card.id === id ? { ...card, text } : card)),
  }));
}

/** Draft request for a card that has not been sent yet. Does not touch the right-panel chat. */
export function setReviewCardRequest(id: string, request: ModelRequestSettings) {
  const next = normalizeModelRequest(request);
  reviewState.update((cur) => ({
    cards: cur.cards.map((card) => (card.id === id && !card.sessionId ? { ...card, request: next } : card)),
  }));
}

export function discardReviewCard(id: string) {
  const card = get(reviewState).cards.find((item) => item.id === id);
  if (!card) return;
  const sessionId = card.sessionId;
  heights.delete(id);
  reviewState.update((cur) => ({ cards: cur.cards.filter((item) => item.id !== id) }));
  bumpLayout();
  if (sessionId) removeReviewSession(sessionId);
}

/** Creates the chat session on first send. The card id stays the same. */
export function ensureReviewSession(id: string): string | null {
  const card = get(reviewState).cards.find((item) => item.id === id);
  if (!card) return null;
  if (card.sessionId) return card.sessionId;
  const sessionId = createReviewSession(
    {
      path: card.path,
      side: card.side,
      line: card.line,
      endLine: reviewRangeEnd(card),
      lineText: card.lineText,
    },
    card.request,
  );
  reviewState.update((cur) => ({
    cards: cur.cards.map((item) => (item.id === id ? { ...item, sessionId, text: '' } : item)),
  }));
  return sessionId;
}

export function clearReviewThreads() {
  const ids = get(reviewState).cards.map((card) => card.sessionId).filter((id): id is string => !!id);
  reviewState.set(emptyState());
  reviewLineCounts.set({});
  reviewFocus.set(null);
  reviewContextMenu.set(null);
  heights.clear();
  bumpLayout();
  for (const id of ids) removeReviewSession(id);
}

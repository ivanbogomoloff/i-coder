import { describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { defaultModelRequest } from '../llm/model-request';
import { modelRequest } from '../stores/app';
import { chatSessions, resetChatSessions } from '../stores/chat-sessions';
import {
  clearReviewThreads,
  discardReviewCard,
  ensureReviewSession,
  openReviewDraft,
  placeReviewAnchor,
  placedReviewCards,
  reviewAnchorLabel,
  reviewState,
  setReviewCardRequest,
} from './review-threads';

describe('placeReviewAnchor', () => {
  const files = new Set(['a.ts']);

  it('keeps a line that is still in the file', () => {
    expect(placeReviewAnchor({ path: 'a.ts', side: 'new', line: 2 }, files, { old: 3, new: 4 })).toBe('line');
  });

  it('keeps the line while that side is not loaded yet', () => {
    expect(placeReviewAnchor({ path: 'a.ts', side: 'new', line: 2 }, files, undefined)).toBe('line');
    expect(placeReviewAnchor({ path: 'a.ts', side: 'old', line: 2 }, files, { old: null, new: 4 })).toBe('line');
  });

  it('moves a missing file or a line past the end off the diff', () => {
    expect(placeReviewAnchor({ path: 'a.ts', side: 'new', line: 9 }, files, { old: 3, new: 4 })).toBe('orphan');
    expect(placeReviewAnchor({ path: 'gone.ts', side: 'new', line: 1 }, files, { old: 1, new: 1 })).toBe('orphan');
  });

  it('keeps every anchor while the snapshot is not ready', () => {
    expect(placeReviewAnchor({ path: 'gone.ts', side: 'new', line: 1 }, null, undefined)).toBe('line');
  });

  it('splits cards between the line and the orphan stack', () => {
    const state = {
      cards: [
        {
          id: 'on',
          path: 'a.ts',
          side: 'new' as const,
          line: 2,
          endLine: 2,
          lineText: 'b',
          text: '',
          request: defaultModelRequest(),
          sessionId: null,
          createdAt: 1,
        },
        {
          id: 'off',
          path: 'gone.ts',
          side: 'old' as const,
          line: 1,
          endLine: 1,
          lineText: '',
          text: '',
          request: defaultModelRequest(),
          sessionId: null,
          createdAt: 2,
        },
      ],
    };
    const placed = placedReviewCards(files, { 'a.ts': { old: 1, new: 2 } }, state);
    expect(placed.line.map((card) => card.id)).toEqual(['on']);
    expect(placed.orphan.map((card) => card.id)).toEqual(['off']);
  });
});

describe('clearReviewThreads', () => {
  it('drops the card and its chat session', () => {
    resetChatSessions();
    openReviewDraft({ path: 'a.ts', side: 'new', line: 2, lineText: 'x' });
    const cardId = get(reviewState).cards[0]?.id ?? '';
    const sessionId = ensureReviewSession(cardId);
    expect(sessionId).toBeTruthy();
    expect(get(chatSessions).some((session) => session.id === sessionId)).toBe(true);
    clearReviewThreads();
    expect(get(reviewState).cards).toEqual([]);
    expect(get(chatSessions).some((session) => session.reviewThread)).toBe(false);
  });

  it('drops a sent thread and its session', () => {
    resetChatSessions();
    clearReviewThreads();
    const cardId = openReviewDraft({ path: 'a.ts', side: 'new', line: 2, lineText: 'x' });
    const sessionId = ensureReviewSession(cardId);
    discardReviewCard(cardId);
    expect(get(reviewState).cards).toEqual([]);
    expect(get(chatSessions).some((session) => session.id === sessionId)).toBe(false);
  });
});

describe('review ranges', () => {
  it('labels one line and a span, and keeps an empty draft on the same span', () => {
    clearReviewThreads();
    expect(reviewAnchorLabel('app.ts', 5, 5)).toBe('app.ts:5');
    expect(reviewAnchorLabel('app.ts', 123, 321)).toBe('app.ts L123:321');
    const first = openReviewDraft({ path: 'app.ts', side: 'new', line: 123, endLine: 321, lineText: 'a\nb' });
    const again = openReviewDraft({ path: 'app.ts', side: 'new', line: 123, endLine: 321, lineText: 'a\nb' });
    const other = openReviewDraft({ path: 'app.ts', side: 'new', line: 123, endLine: 124, lineText: 'a' });
    expect(again).toBe(first);
    expect(other).not.toBe(first);
    expect(get(reviewState).cards).toHaveLength(2);
  });

  it('gives the new session the card draft instead of the shared chat request', () => {
    resetChatSessions();
    clearReviewThreads();
    const shared = get(modelRequest);
    const draft = defaultModelRequest();
    draft.preset = 'low';
    const cardId = openReviewDraft({ path: 'app.ts', side: 'new', line: 4, lineText: 'x' });
    setReviewCardRequest(cardId, draft);
    const sessionId = ensureReviewSession(cardId);
    const session = get(chatSessions).find((item) => item.id === sessionId);
    expect(session?.request?.preset).toBe(draft.preset);
    expect(session?.reviewThread).toMatchObject({ line: 4, endLine: 4, lineText: 'x' });
    expect(get(modelRequest)).toEqual(shared);
    clearReviewThreads();
  });
});

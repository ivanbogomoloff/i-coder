import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import type { ChatMessage } from '../types';
import { defaultModelRequest } from '../llm/model-request';
import { loadHandleValue, saveHandleValue } from '../fs/idb';
import { chatHistoryLimit } from './app';
import {
  activateChatArchive,
  chatArchive,
  deactivateChatArchive,
  flushChatArchive,
  mergeChatArchive,
  type ChatArchiveEntry,
} from './chat-archive';
import {
  activeChatSessionId,
  appendSessionMessage,
  chatSessions,
  resetChatSessions,
  type ChatSession,
} from './chat-sessions';

vi.mock('../fs/idb', () => ({
  loadHandleValue: vi.fn(async () => null),
  saveHandleValue: vi.fn(async () => {}),
}));

const load = vi.mocked(loadHandleValue);
const save = vi.mocked(saveHandleValue);

function user(content: string): ChatMessage {
  return { id: `m-${content}`, role: 'user', content, createdAt: 1 };
}

function session(id: string, createdAt: number, messages: ChatMessage[] = []): ChatSession {
  return {
    id,
    n: 1,
    createdAt,
    messages,
    plan: null,
    draftText: '',
    modelId: null,
    mode: 'agent',
    request: defaultModelRequest(),
    title: '',
    fileProtocol: 'search-replace',
  };
}

function entry(id: string, createdAt: number, content = id): ChatArchiveEntry {
  return {
    id,
    n: 1,
    createdAt,
    title: '',
    messages: [user(content)],
    plan: null,
    mode: 'agent',
    modelId: null,
    request: defaultModelRequest(),
    fileProtocol: 'search-replace',
  };
}

describe('mergeChatArchive', () => {
  it('skips a session that has no user message and keeps a closed chat', () => {
    const next = mergeChatArchive(
      [entry('closed', 5)],
      [session('empty', 9), session('live', 8, [user('привет')])],
      3,
    );
    expect(next.map((item) => item.id)).toEqual(['live', 'closed']);
  });

  it('drops the oldest chat when a newer one exceeds the limit', () => {
    const next = mergeChatArchive(
      [entry('a', 1), entry('b', 2), entry('c', 3)],
      [session('d', 4, [user('четвёртый')])],
      3,
    );
    expect(next.map((item) => item.id)).toEqual(['d', 'c', 'b']);
  });

  it('keeps the original createdAt when an open chat is updated', () => {
    const next = mergeChatArchive(
      [entry('a', 10, 'старое')],
      [session('a', 99, [user('старое'), user('новое')])],
      3,
    );
    expect(next).toHaveLength(1);
    expect(next[0]?.createdAt).toBe(10);
    expect(next[0]?.messages).toHaveLength(2);
  });

  it('keeps the recorded token spend of a live chat', () => {
    const live = session('live', 8, [user('привет')]);
    live.tokenUsage = {
      requests: 2,
      promptTokens: 200,
      completionTokens: 20,
      precachedTokens: 40,
      reasoningTokens: 4,
      billableTokens: 200,
      hasBilling: true,
    };
    const next = mergeChatArchive([], [live], 3);
    expect(next[0]?.tokenUsage).toEqual(live.tokenUsage);
  });

  it('returns an empty archive when the limit is 0', () => {
    expect(mergeChatArchive([entry('a', 1)], [session('a', 1, [user('привет')])], 0)).toEqual([]);
  });
});

describe('chat archive storage', () => {
  beforeEach(() => {
    deactivateChatArchive();
    resetChatSessions();
    chatHistoryLimit.set(3);
    load.mockReset();
    load.mockResolvedValue(null);
    save.mockReset();
  });

  it('clears stored history when the limit is 0', async () => {
    load.mockResolvedValueOnce({ version: 1, entries: [entry('old', 10, 'привет мир')] });
    chatHistoryLimit.set(0);
    await activateChatArchive('proj-a');
    expect(get(chatArchive)).toEqual([]);
    expect(save).toHaveBeenCalledWith('chatArchive:proj-a', { version: 1, entries: [] });
  });

  it('evicts the oldest stored chat when a fourth one appears', async () => {
    chatHistoryLimit.set(3);
    load.mockResolvedValueOnce({
      version: 1,
      entries: [entry('a', 1), entry('b', 2), entry('c', 3)],
    });
    await activateChatArchive('proj-b');
    save.mockClear();

    resetChatSessions();
    const id = get(activeChatSessionId);
    appendSessionMessage(id, user('новый чат'));
    await flushChatArchive();

    const saved = save.mock.calls.at(-1)?.[1] as { entries: { id: string }[] };
    expect(saved.entries.map((item) => item.id)).toEqual([id, 'c', 'b']);
    expect(get(chatArchive).map((item) => item.id)).toEqual([id, 'c', 'b']);
    expect(get(chatSessions)).toHaveLength(1);
  });

  it('loads a stored token ledger', async () => {
    const stored = entry('kept', 4);
    stored.tokenUsage = {
      requests: 1,
      promptTokens: 50,
      completionTokens: 5,
      precachedTokens: 0,
      reasoningTokens: 0,
      billableTokens: 55,
      hasBilling: true,
    };
    load.mockResolvedValueOnce({ version: 1, entries: [stored] });
    await activateChatArchive('proj-usage');
    expect(get(chatArchive)[0]?.tokenUsage).toEqual(stored.tokenUsage);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { activeModelId, chatMode, modelRequest, models } from './app';
import { stopSession } from '../agent/loop';
import {
  activeChatSessionId,
  appendSessionMessage,
  bindStopSessionRun,
  chatSessions,
  closeOtherChatSessions,
  createChatSession,
  createReviewSession,
  normalizeProjectChat,
  openArchivedChatSession,
  openChatRequest,
  readSessionMessages,
  readSessionReview,
  readSessionTokenUsage,
  recordSessionTokenUsage,
  requestOpenChat,
  resetChatSessions,
  removeReviewSession,
  replaceProjectChat,
  resetSessionTokenUsage,
  snapshotProjectChat,
  sessionTitle,
  switchChatSession,
  writeSessionDbClient,
  writeSessionHttpClient,
  writeSessionMode,
  writeSessionModel,
  writeSessionPlan,
  writeSessionTitle,
  type ChatSession,
} from './chat-sessions';
import { planState } from './plan-state';
import { ui } from './app';
import { planTabId } from '../fs/editor';
import { beginPlanDraft, cancelPlan, finishPlanDraft, openArchivedPlan } from './plan';
import {
  clearPlanArchiveStore,
  getArchivedPlan,
  hasArchivedPlan,
  planArchiveIds,
} from './plan-archive';
import type { ChatMessage, LlmModel } from '../types';
import { defaultModelRequest, selectModelRequestPreset } from '../llm/model-request';

vi.mock('./project-history', () => ({
  currentProjectKey: vi.fn(() => 'test-project'),
}));

function user(content: string, displayContent?: string): ChatMessage {
  return {
    id: 'u',
    role: 'user',
    content,
    ...(displayContent ? { displayContent } : {}),
    createdAt: 1,
  };
}

describe('requestOpenChat', () => {
  it('queues prompt and trimmed title for ChatPanel', () => {
    openChatRequest.set(null);
    requestOpenChat('Сделай рефакторинг', '  Рефакторинг  ');
    expect(get(openChatRequest)).toEqual({
      prompt: 'Сделай рефакторинг',
      title: 'Рефакторинг',
    });
  });

  it('queues conflict-resolve send with mentions', () => {
    openChatRequest.set(null);
    requestOpenChat('resolve', 'Конфликты: a.php', {
      conflictResolve: true,
      send: true,
      mentions: [{ path: 'a.php', kind: 'conflict' }],
    });
    expect(get(openChatRequest)).toEqual({
      prompt: 'resolve',
      title: 'Конфликты: a.php',
      conflictResolve: true,
      send: true,
      mentions: [{ path: 'a.php', kind: 'conflict' }],
    });
  });

  it('keeps mentions on a draft that is not sent immediately', () => {
    openChatRequest.set(null);
    requestOpenChat('Что делает этот код?', 'Что делает этот код?', {
      mentions: [{ path: 'src/app.ts', startLine: 4, endLine: 12 }],
    });
    expect(get(openChatRequest)).toEqual({
      prompt: 'Что делает этот код?',
      title: 'Что делает этот код?',
      mentions: [{ path: 'src/app.ts', startLine: 4, endLine: 12 }],
    });
  });

  it('queues an http-client tab without sending', () => {
    openChatRequest.set(null);
    requestOpenChat('', 'backend.http', {
      httpClient: { path: 'docs/backend.http', line: 12 },
    });
    expect(get(openChatRequest)).toEqual({
      prompt: '',
      title: 'backend.http',
      httpClient: { path: 'docs/backend.http', line: 12 },
    });
  });
});

describe('http client session mode', () => {
  it('stays in agent mode', () => {
    resetChatSessions();
    const id = get(activeChatSessionId);
    writeSessionHttpClient(id, { path: 'api.http', line: 4 });
    writeSessionMode(id, 'ask');
    const session = get(chatSessions).find((item) => item.id === id);
    expect(session?.httpClient).toEqual({ path: 'api.http', line: 4 });
    expect(session?.mode).toBe('agent');
    expect(get(chatMode)).toBe('agent');
  });
});

describe('database client session mode', () => {
  it('stays in agent mode', () => {
    resetChatSessions();
    const id = get(activeChatSessionId);
    writeSessionDbClient(id, {
      connectionId: 'conn-1',
      name: 'local',
      engine: 'postgresql',
      database: 'app',
      table: null,
    });
    writeSessionMode(id, 'ask');
    const session = get(chatSessions).find((item) => item.id === id);
    expect(session?.dbClient).toEqual({
      connectionId: 'conn-1',
      name: 'local',
      engine: 'postgresql',
      database: 'app',
      table: null,
    });
    expect(session?.mode).toBe('agent');
    expect(get(chatMode)).toBe('agent');
  });

  it('queues a database tab without sending', () => {
    openChatRequest.set(null);
    requestOpenChat('', 'local', {
      dbClient: {
        connectionId: 'conn-1',
        name: 'local',
        engine: 'postgresql',
        database: 'app',
        table: 'app.public.users',
      },
    });
    expect(get(openChatRequest)?.dbClient?.name).toBe('local');
    expect(get(openChatRequest)?.title).toBe('local');
    expect(get(openChatRequest)?.send).toBeUndefined();
  });
});

describe('sessionTitle', () => {
  it('uses the session number until a user message is sent', () => {
    const session = { n: 2, messages: [] } as Pick<ChatSession, 'n' | 'messages'>;
    expect(sessionTitle(session)).toBe('Chat 2');
  });

  it('uses the first four words of the first user message', () => {
    expect(sessionTitle({ n: 1, messages: [user('  один   два три четыре пять')] })).toBe('один два три четыре');
    expect(sessionTitle({ n: 3, messages: [user('hidden', 'видимый текст')] })).toBe('видимый текст');
  });

  it('prefers a custom tab title', () => {
    expect(sessionTitle({ n: 2, title: '  Черновик  ', messages: [user('другой текст')] })).toBe('Черновик');
    expect(sessionTitle({ n: 2, title: '   ', messages: [] })).toBe('Chat 2');
  });
});

describe('normalizeProjectChat', () => {
  it('wraps a legacy message array as session 1 and keeps the legacy plan', () => {
    const plan = { markdown: '# План', tasks: [], status: 'ready' as const };
    const doc = normalizeProjectChat([user('привет мир')], plan);
    expect(doc.version).toBe(2);
    expect(doc.sessions).toHaveLength(1);
    expect(doc.sessions[0]?.n).toBe(1);
    expect(doc.sessions[0]?.messages[0]?.content).toBe('привет мир');
    expect(doc.sessions[0]?.plan).toEqual(plan);
    expect(doc.activeId).toBe(doc.sessions[0]?.id);
  });

  it('starts an empty session when nothing was stored', () => {
    const doc = normalizeProjectChat(null, { markdown: 'чужой', tasks: [], status: 'ready' });
    expect(doc.sessions).toHaveLength(1);
    expect(doc.sessions[0]?.messages).toEqual([]);
    expect(doc.sessions[0]?.plan).toBeNull();
  });

  it('keeps a stored model and fills a missing one from the current choice', () => {
    activeModelId.set('model-current');
    const stored = normalizeProjectChat(
      {
        version: 2,
        activeId: 's1',
        sessions: [
          { id: 's1', n: 1, messages: [], plan: null, draftText: '', modelId: 'model-a' },
          { id: 's2', n: 2, messages: [], plan: null, draftText: '' },
        ],
      },
      null,
    );
    expect(stored.sessions[0]?.modelId).toBe('model-a');
    expect(stored.sessions[1]?.modelId).toBe('model-current');
  });

  it('keeps a stored tab title and leaves a missing one empty', () => {
    const stored = normalizeProjectChat(
      {
        version: 2,
        activeId: 's1',
        sessions: [
          { id: 's1', n: 1, messages: [], plan: null, draftText: '', title: '  Макет  ' },
          { id: 's2', n: 2, messages: [], plan: null, draftText: '' },
        ],
      },
      null,
    );
    expect(stored.sessions[0]?.title).toBe('Макет');
    expect(stored.sessions[1]?.title).toBe('');
  });

  it('keeps an http-client binding and forces agent mode', () => {
    const stored = normalizeProjectChat(
      {
        version: 2,
        activeId: 's1',
        sessions: [
          {
            id: 's1',
            n: 1,
            messages: [],
            plan: null,
            draftText: '',
            mode: 'ask',
            httpClient: { path: '  backend.http  ', line: 0 },
          },
        ],
      },
      null,
    );
    expect(stored.sessions[0]?.httpClient).toEqual({ path: 'backend.http', line: null });
    expect(stored.sessions[0]?.mode).toBe('agent');
  });

  it('keeps a database binding and forces agent mode', () => {
    const stored = normalizeProjectChat(
      {
        version: 2,
        activeId: 's1',
        sessions: [
          {
            id: 's1',
            n: 1,
            messages: [],
            plan: null,
            draftText: '',
            mode: 'plan',
            dbClient: {
              connectionId: ' conn-1 ',
              name: ' local ',
              engine: 'postgresql',
              database: 'app',
              table: ' app.public.users ',
            },
          },
        ],
      },
      null,
    );
    expect(stored.sessions[0]?.dbClient).toEqual({
      connectionId: 'conn-1',
      name: 'local',
      engine: 'postgresql',
      database: 'app',
      table: 'app.public.users',
    });
    expect(stored.sessions[0]?.mode).toBe('agent');
  });
});

describe('session tab title and close others', () => {
  it('stores a trimmed title and clears it when the name is empty', () => {
    resetChatSessions();
    const id = get(activeChatSessionId);
    writeSessionTitle(id, '  План вёрстки  ');
    expect(get(chatSessions).find((session) => session.id === id)?.title).toBe('План вёрстки');
    writeSessionTitle(id, '   ');
    expect(get(chatSessions).find((session) => session.id === id)?.title).toBe('');
  });

  it('keeps one session and stops the rest', () => {
    const stopped: string[] = [];
    bindStopSessionRun((id) => stopped.push(id));
    try {
      resetChatSessions();
      const first = get(activeChatSessionId);
      const second = createChatSession();
      const third = createChatSession();
      switchChatSession(third);
      closeOtherChatSessions(second);
      expect(get(chatSessions).map((session) => session.id)).toEqual([second]);
      expect(get(activeChatSessionId)).toBe(second);
      expect(stopped).toEqual([first, third]);
    } finally {
      bindStopSessionRun((id) => stopSession(id));
    }
  });
});

describe('session model', () => {
  it('changes the model of the visible session only', () => {
    activeModelId.set('model-a');
    resetChatSessions();
    const first = get(activeChatSessionId);
    const second = createChatSession();
    switchChatSession(second);
    activeModelId.set('model-b');

    const sessions = get(chatSessions);
    expect(sessions.find((session) => session.id === first)?.modelId).toBe('model-a');
    expect(sessions.find((session) => session.id === second)?.modelId).toBe('model-b');

    switchChatSession(first);
    expect(get(activeModelId)).toBe('model-a');
    switchChatSession(second);
    expect(get(activeModelId)).toBe('model-b');
  });
});

describe('session mode and request', () => {
  it('changes the mode and request of the visible session only', () => {
    chatMode.set('agent');
    modelRequest.set(defaultModelRequest());
    resetChatSessions();
    const first = get(activeChatSessionId);
    const second = createChatSession();
    switchChatSession(second);
    chatMode.set('ask');
    modelRequest.set(selectModelRequestPreset(get(modelRequest), 'high'));

    const sessions = get(chatSessions);
    expect(sessions.find((session) => session.id === first)?.mode).toBe('agent');
    expect(sessions.find((session) => session.id === second)?.mode).toBe('ask');
    expect(sessions.find((session) => session.id === first)?.request.preset).toBe('medium');
    expect(sessions.find((session) => session.id === second)?.request.preset).toBe('high');

    switchChatSession(first);
    expect(get(chatMode)).toBe('agent');
    expect(get(modelRequest).preset).toBe('medium');
    switchChatSession(second);
    expect(get(chatMode)).toBe('ask');
    expect(get(modelRequest).preset).toBe('high');
  });

  it('keeps each session plan when another session drafts', () => {
    resetChatSessions();
    const first = get(activeChatSessionId);
    const ready = {
      markdown: '### Этап 1: Страница\n- [ ] CREATE (Файл: `a.ts`): Сделать.',
      tasks: [],
      status: 'ready' as const,
    };
    writeSessionPlan(first, ready);
    const second = createChatSession();
    switchChatSession(second);
    expect(get(planState)).toBeNull();
    writeSessionPlan(second, { markdown: 'черновик второй сессии', tasks: [], status: 'drafting' });

    expect(get(chatSessions).find((session) => session.id === first)?.plan?.markdown).toContain('Этап 1');
    switchChatSession(first);
    expect(get(planState)?.markdown).toContain('Этап 1');
    expect(get(chatSessions).find((session) => session.id === second)?.plan?.markdown).toBe(
      'черновик второй сессии',
    );
  });

  it('keeps every session plan tab when the chat session changes', () => {
    resetChatSessions();
    const first = get(activeChatSessionId);
    const ready = {
      markdown: '### Этап 1: Страница\n- [ ] CREATE (Файл: `a.ts`): Сделать.',
      tasks: [],
      status: 'ready' as const,
    };
    writeSessionPlan(first, ready);
    const second = createChatSession();
    switchChatSession(second);
    writeSessionPlan(second, {
      markdown: '### Этап 2: Ещё\n- [ ] CREATE (Файл: `b.ts`): Другое.',
      tasks: [],
      status: 'ready' as const,
    });
    switchChatSession(first);
    const tabs = get(ui).openTabs;
    expect(tabs).toContain(planTabId(first));
    expect(tabs).toContain(planTabId(second));
    expect(get(planState)?.markdown).toContain('Этап 1');
  });

  it('hides the plan tab during a first draft and restores it when the run stops', () => {
    resetChatSessions();
    const id = get(activeChatSessionId);
    beginPlanDraft(id);
    expect(get(ui).openTabs).not.toContain(planTabId(id));
    finishPlanDraft(id, '- [ ] CREATE (Файл: `a.ts`): Сделать.');
    expect(get(ui).openTabs).toContain(planTabId(id));
    expect(get(planState)?.markdown).toContain('a.ts');
  });

  it('keeps the plan tab open with the current plan during a correction run', () => {
    resetChatSessions();
    const id = get(activeChatSessionId);
    writeSessionPlan(id, {
      markdown: '### Этап 1: Страница\n- [ ] CREATE (Файл: `a.ts`): Сделать.',
      tasks: [],
      status: 'ready' as const,
    });
    expect(get(ui).openTabs).toContain(planTabId(id));
    beginPlanDraft(id);
    expect(get(ui).openTabs).toContain(planTabId(id));
    expect(get(planState)?.markdown).toContain('Этап 1');
    finishPlanDraft(id, null);
    expect(get(ui).openTabs).toContain(planTabId(id));
    expect(get(planState)?.markdown).toContain('Этап 1');
    beginPlanDraft(id);
    expect(get(ui).openTabs).toContain(planTabId(id));
    finishPlanDraft(id, '- [ ] CREATE (Файл: `b.ts`): Новое.');
    expect(get(ui).openTabs).toContain(planTabId(id));
    expect(get(planState)?.markdown).toContain('b.ts');
  });

  it('keeps the current plan when a correction reply contains no extractable plan', () => {
    resetChatSessions();
    const id = get(activeChatSessionId);
    writeSessionPlan(id, {
      markdown: '### Этап 1: Страница\n- [ ] CREATE (Файл: `a.ts`): Сделать.',
      tasks: [],
      status: 'ready' as const,
    });
    beginPlanDraft(id);
    finishPlanDraft(id, '<thought>Проверяю структуру.</thought>\n<list_directory path=""></list_directory>');
    expect(get(ui).openTabs).toContain(planTabId(id));
    expect(get(planState)?.markdown).toContain('a.ts');
  });

  it('archives a ready plan on the final planReply and restores it after cancel', () => {
    localStorage.clear();
    clearPlanArchiveStore();
    resetChatSessions();
    const id = get(activeChatSessionId);
    appendSessionMessage(id, {
      id: 'plan-msg-1',
      role: 'assistant',
      content: '- [ ] CREATE (Файл: `a.ts`): Сделать.\n<done />',
      planReply: true,
      final: true,
      createdAt: Date.now(),
    });
    beginPlanDraft(id);
    finishPlanDraft(id, '- [ ] CREATE (Файл: `a.ts`): Сделать.');

    const planId = get(planState)?.id;
    expect(planId).toBeTruthy();
    expect(readSessionMessages(id).find((m) => m.id === 'plan-msg-1')?.planId).toBe(planId);
    expect(hasArchivedPlan(planId!)).toBe(true);
    expect(get(planArchiveIds).has(planId!)).toBe(true);

    cancelPlan(id);
    expect(get(planState)).toBeNull();
    expect(get(ui).openTabs).not.toContain(planTabId(id));
    expect(hasArchivedPlan(planId!)).toBe(true);
    expect(getArchivedPlan(planId!)?.plan.markdown).toContain('a.ts');

    openArchivedPlan(planId!, id);
    expect(get(planState)?.id).toBe(planId);
    expect(get(planState)?.markdown).toContain('a.ts');
    expect(get(ui).openTabs).toContain(planTabId(id));
  });

  it('fills a missing mode and request from the fallback', () => {
    const request = selectModelRequestPreset(defaultModelRequest(), 'low');
    const doc = normalizeProjectChat(
      {
        version: 2,
        activeId: 's2',
        sessions: [{ id: 's2', n: 1, messages: [], plan: null }],
      },
      null,
      { mode: 'ask', request },
    );
    expect(doc.sessions[0]?.mode).toBe('ask');
    expect(doc.sessions[0]?.request.preset).toBe('low');
  });

  it('keeps a positive createdAt and drops a missing or invalid one', () => {
    const doc = normalizeProjectChat(
      {
        version: 2,
        activeId: 's1',
        sessions: [
          { id: 's1', n: 1, messages: [], plan: null, createdAt: 1_700_000_000_000 },
          { id: 's2', n: 2, messages: [], plan: null, createdAt: -5 },
          { id: 's3', n: 3, messages: [], plan: null },
        ],
      },
      null,
    );
    expect(doc.sessions[0]?.createdAt).toBe(1_700_000_000_000);
    expect(doc.sessions[1]?.createdAt).toBeUndefined();
    expect(doc.sessions[2]?.createdAt).toBeUndefined();
  });

  it('keeps a stored file protocol and defaults a missing one to search-replace', () => {
    const doc = normalizeProjectChat(
      {
        version: 2,
        activeId: 's1',
        sessions: [
          { id: 's1', n: 1, messages: [], plan: null, fileProtocol: 'line-patches' },
          { id: 's2', n: 2, messages: [], plan: null },
        ],
      },
      null,
    );
    expect(doc.sessions[0]?.fileProtocol).toBe('line-patches');
    expect(doc.sessions[1]?.fileProtocol).toBe('search-replace');
  });

  it('keeps a stored prompt date and drops an invalid one', () => {
    const doc = normalizeProjectChat(
      {
        version: 2,
        activeId: 's1',
        sessions: [
          { id: 's1', n: 1, messages: [], plan: null, promptDate: '2026-12-20' },
          { id: 's2', n: 2, messages: [], plan: null, promptDate: 'yesterday' },
        ],
      },
      null,
    );
    expect(doc.sessions[0]?.promptDate).toBe('2026-12-20');
    expect(doc.sessions[1]?.promptDate).toBeUndefined();
  });
});

describe('openArchivedChatSession', () => {
  it('opens a new tab even when a chat with the same id is already open', () => {
    resetChatSessions();
    const openId = get(activeChatSessionId);
    appendSessionMessage(openId, user('первый'));
    const again = openArchivedChatSession({
      id: openId,
      messages: [user('из архива')],
      plan: null,
      title: 'Снимок',
      mode: 'agent',
      modelId: null,
      request: defaultModelRequest(),
      fileProtocol: 'search-replace',
    });
    expect(again).not.toBe(openId);
    expect(get(activeChatSessionId)).toBe(again);
    expect(get(chatSessions)).toHaveLength(2);
    const restored = get(chatSessions).find((session) => session.id === again);
    expect(restored?.title).toBe('Снимок');
    expect(restored?.messages[0]?.content).toContain('из архива');
    expect(get(chatSessions).find((session) => session.id === openId)?.messages[0]?.content).toContain(
      'первый',
    );

    const created = openArchivedChatSession({
      id: 'closed',
      messages: [user('старый чат про индексы')],
      plan: null,
      title: 'Архив',
      mode: 'ask',
      modelId: null,
      request: defaultModelRequest(),
      fileProtocol: 'search-replace',
    });
    expect(created).not.toBe('closed');
    expect(get(activeChatSessionId)).toBe(created);
    expect(get(chatSessions)).toHaveLength(3);
    const opened = get(chatSessions).find((session) => session.id === created);
    expect(opened?.title).toBe('Архив');
    expect(opened?.mode).toBe('ask');
    expect(opened?.messages[0]?.content).toContain('старый');
  });
});

describe('session file protocol snapshot', () => {
  function byok(fileEditMode?: LlmModel['fileEditMode']): LlmModel {
    return {
      id: 'qwen',
      name: 'Qwen',
      provider: 'ollama',
      baseURL: 'http://localhost:11434/v1',
      modelId: 'qwen',
      apiKey: '',
      proxyUrl: '',
      ...(fileEditMode ? { fileEditMode } : {}),
    };
  }

  it('freezes the model mode at creation and leaves older sessions alone', () => {
    models.set([byok('line-patches')]);
    activeModelId.set('qwen');
    resetChatSessions();
    const first = get(activeChatSessionId);
    expect(get(chatSessions).find((session) => session.id === first)?.fileProtocol).toBe('line-patches');

    models.set([byok()]);
    expect(get(chatSessions).find((session) => session.id === first)?.fileProtocol).toBe('line-patches');
    writeSessionModel(first, 'other');
    expect(get(chatSessions).find((session) => session.id === first)?.fileProtocol).toBe('line-patches');

    const second = createChatSession();
    expect(get(chatSessions).find((session) => session.id === second)?.fileProtocol).toBe('search-replace');
  });
});

describe('session token usage', () => {
  const call = {
    promptTokens: 100,
    completionTokens: 10,
    precachedTokens: 40,
    reasoningTokens: 2,
    billableTokens: 90,
  };

  it('adds every call and keeps the ledger on a reloaded chat', () => {
    resetChatSessions();
    const id = get(activeChatSessionId);
    recordSessionTokenUsage(id, call);
    recordSessionTokenUsage(id, { ...call, billableTokens: 90 });
    expect(readSessionTokenUsage(id)).toEqual({
      requests: 2,
      promptTokens: 200,
      completionTokens: 20,
      precachedTokens: 80,
      reasoningTokens: 4,
      billableTokens: 180,
      hasBilling: true,
    });

    const stored = normalizeProjectChat(
      { version: 2, activeId: id, sessions: get(chatSessions) },
      null,
    );
    expect(stored.sessions.find((session) => session.id === id)?.tokenUsage?.requests).toBe(2);
  });

  it('drops the ledger when the chat is cleared and ignores an empty call', () => {
    resetChatSessions();
    const id = get(activeChatSessionId);
    recordSessionTokenUsage(id, { promptTokens: 0, completionTokens: 0, precachedTokens: 0, reasoningTokens: 0 });
    expect(readSessionTokenUsage(id)).toBeNull();
    recordSessionTokenUsage(id, call);
    resetSessionTokenUsage(id);
    expect(readSessionTokenUsage(id)).toBeNull();
  });

  it('restores the ledger when an archived chat is opened', () => {
    resetChatSessions();
    const opened = openArchivedChatSession({
      id: 'old',
      messages: [{ id: 'u', role: 'user', content: 'привет', createdAt: 1 }],
      plan: null,
      title: '',
      mode: 'agent',
      modelId: null,
      request: defaultModelRequest(),
      fileProtocol: 'search-replace',
      tokenUsage: {
        requests: 3,
        promptTokens: 300,
        completionTokens: 30,
        precachedTokens: 0,
        reasoningTokens: 0,
        billableTokens: 330,
        hasBilling: true,
      },
    });
    expect(readSessionTokenUsage(opened)?.requests).toBe(3);
    expect(readSessionTokenUsage(opened)?.billableTokens).toBe(330);
  });
});

describe('review sessions', () => {
  it('stays out of the saved chat and survives a project reload', () => {
    resetChatSessions();
    const visible = get(activeChatSessionId);
    const mode = get(chatMode);
    const reviewId = createReviewSession({ path: 'src/a.ts', side: 'new', line: 4, lineText: 'const x = 1' });
    try {
      expect(readSessionReview(reviewId)?.line).toBe(4);
      const snap = snapshotProjectChat();
      expect(snap.sessions.some((session) => session.id === reviewId)).toBe(false);
      expect(snap.activeId).toBe(visible);
      switchChatSession(reviewId);
      expect(get(activeChatSessionId)).toBe(visible);
      writeSessionMode(reviewId, mode === 'ask' ? 'agent' : 'ask');
      expect(get(chatMode)).toBe(mode);
      writeSessionPlan(reviewId, { markdown: '# План', tasks: [], status: 'ready' });
      expect(get(ui).openTabs.includes(planTabId(reviewId))).toBe(false);
      replaceProjectChat(snap);
      expect(get(chatSessions).some((session) => session.id === reviewId)).toBe(true);
      expect(get(activeChatSessionId)).toBe(visible);
    } finally {
      removeReviewSession(reviewId);
    }
  });

  it('is not closed together with the other chat tabs', () => {
    resetChatSessions();
    const visible = get(activeChatSessionId);
    const reviewId = createReviewSession({ path: 'a.ts', side: 'old', line: 1, lineText: '' });
    const extra = createChatSession();
    try {
      closeOtherChatSessions(visible);
      expect(get(chatSessions).some((session) => session.id === reviewId)).toBe(true);
      expect(get(chatSessions).some((session) => session.id === extra)).toBe(false);
      expect(get(chatSessions).some((session) => session.id === visible)).toBe(true);
    } finally {
      removeReviewSession(reviewId);
    }
  });
});

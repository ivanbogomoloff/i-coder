import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../platform/detect', () => ({ isDesktop: () => true }));

import { normalizeProjectChat, resetChatSessions } from './chat-sessions';
import { chatMode } from './app';

describe('desktop general-mode migration', () => {
  beforeEach(() => {
    chatMode.set('agent');
    resetChatSessions();
  });

  it('moves stored code-agent sessions to general once and leaves a later code choice', () => {
    const first = normalizeProjectChat(
      {
        version: 2,
        activeId: 's1',
        sessions: [
          {
            id: 's1',
            n: 1,
            messages: [],
            mode: 'agent',
            fileProtocol: 'search-replace',
          },
          {
            id: 's2',
            n: 2,
            messages: [],
            mode: 'agent',
            fileProtocol: 'search-replace',
            httpClient: { path: 'api.http', line: null },
          },
        ],
      },
      null,
    );
    expect(first.generalDefaultMigrated).toBe(true);
    expect(first.sessions.find((session) => session.id === 's1')?.mode).toBe('general');
    expect(first.sessions.find((session) => session.id === 's2')?.mode).toBe('agent');

    const again = normalizeProjectChat(
      {
        ...first,
        sessions: first.sessions.map((session) =>
          session.id === 's1' ? { ...session, mode: 'agent' as const } : session,
        ),
      },
      null,
    );
    expect(again.sessions.find((session) => session.id === 's1')?.mode).toBe('agent');
  });
});

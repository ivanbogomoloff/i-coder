import { describe, expect, it } from 'vitest';
import { agentRunNeedsWriteLock, isAgentLike, normalizeChatMode } from './chat-mode';

describe('chat mode helpers', () => {
  it('treats terminal and browser as agent-like modes', () => {
    expect(isAgentLike('general')).toBe(true);
    expect(isAgentLike('agent')).toBe(true);
    expect(isAgentLike('terminal')).toBe(true);
    expect(isAgentLike('browser')).toBe(true);
    expect(isAgentLike('plan')).toBe(false);
    expect(isAgentLike('ask')).toBe(false);
  });

  it('keeps the known modes', () => {
    expect(normalizeChatMode('plan')).toBe('plan');
    expect(normalizeChatMode('ask')).toBe('ask');
    expect(normalizeChatMode('agent')).toBe('agent');
  });

  it('falls back to the given mode for terminal and browser outside the desktop app', () => {
    // Vitest runs without the Tauri runtime, so desktop-only modes must not stick.
    expect(normalizeChatMode('general', 'agent')).toBe('agent');
    expect(normalizeChatMode('terminal', 'agent')).toBe('agent');
    expect(normalizeChatMode('terminal', 'plan')).toBe('plan');
    expect(normalizeChatMode('browser', 'agent')).toBe('agent');
    expect(normalizeChatMode('browser', 'ask')).toBe('ask');
  });

  it('locks terminal runs always and other agents only in sequential mode', () => {
    expect(agentRunNeedsWriteLock('terminal', false)).toBe(true);
    expect(agentRunNeedsWriteLock('terminal', true)).toBe(true);
    expect(agentRunNeedsWriteLock('agent', true)).toBe(true);
    expect(agentRunNeedsWriteLock('general', true)).toBe(true);
    expect(agentRunNeedsWriteLock('general', false)).toBe(false);
    expect(agentRunNeedsWriteLock('agent', false)).toBe(false);
    expect(agentRunNeedsWriteLock('browser', true)).toBe(true);
    expect(agentRunNeedsWriteLock('browser', false)).toBe(false);
    expect(agentRunNeedsWriteLock('plan', true)).toBe(false);
    expect(agentRunNeedsWriteLock('ask', false)).toBe(false);
  });

  it('falls back on unknown values', () => {
    expect(normalizeChatMode('nonsense')).toBe('agent');
    expect(normalizeChatMode(undefined, 'ask')).toBe('ask');
  });
});

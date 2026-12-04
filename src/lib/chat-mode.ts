import type { ChatMode } from './types';
import { isDesktop } from './platform/detect';

/**
 * Chat modes that run the agent loop (step iteration, write queue, step limit).
 * `terminal` is an agent with shell access. `browser` drives the embedded browser.
 */
export function isAgentLike(mode: ChatMode): boolean {
  return mode === 'general' || mode === 'agent' || mode === 'terminal' || mode === 'browser';
}

/**
 * Global write lock for a new run.
 * Terminal always waits. Other agent runs wait only in sequential mode.
 */
export function agentRunNeedsWriteLock(mode: ChatMode, sequential: boolean): boolean {
  if (mode === 'terminal') return true;
  return isAgentLike(mode) && sequential;
}

/** Parses a persisted or external mode. `general`, `terminal`, and `browser` survive only in the desktop build. */
export function normalizeChatMode(raw: unknown, fallback: ChatMode = 'agent'): ChatMode {
  if (raw === 'general') return isDesktop() ? 'general' : fallback;
  if (raw === 'terminal') return isDesktop() ? 'terminal' : fallback;
  if (raw === 'browser') return isDesktop() ? 'browser' : fallback;
  if (raw === 'agent' || raw === 'plan' || raw === 'ask') return raw;
  return fallback;
}

/** Desktop default. Web stays on the code agent. */
export function defaultChatMode(): ChatMode {
  return isDesktop() ? 'general' : 'agent';
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  freezeSessionPromptDate,
  hostEnvironmentForPrompt,
  localDateYmd,
  peekHostEnvironment,
  readHostEnvironment,
  refreshHostEnvironment,
  resetHostEnvironmentCache,
} from './host-environment';
import {
  createChatSession,
  readSessionPromptDate,
  resetChatSessions,
  writeSessionPromptDate,
} from '../stores/chat-sessions';

const desktopEnv = vi.hoisted(() => ({ on: true }));
const invoke = vi.hoisted(() => vi.fn());

vi.mock('../platform/detect', () => ({
  isDesktop: () => desktopEnv.on,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

const snapshot = {
  os: 'linux',
  arch: 'x86_64',
  shell: '/bin/bash',
  installedCli: ['rg', 'git', 'docker'],
  uid: 1000,
  gid: 1000,
};

describe('host environment cache', () => {
  beforeEach(() => {
    desktopEnv.on = true;
    invoke.mockReset();
    invoke.mockResolvedValue(snapshot);
    resetHostEnvironmentCache();
    resetChatSessions();
  });

  afterEach(() => {
    resetHostEnvironmentCache();
  });

  it('collects once and reuses the cache until refresh', async () => {
    await refreshHostEnvironment();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(peekHostEnvironment()?.os).toBe('linux');
    await readHostEnvironment();
    await readHostEnvironment();
    expect(invoke).toHaveBeenCalledTimes(1);
    resetHostEnvironmentCache();
    await refreshHostEnvironment();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('does not invoke on the web', async () => {
    desktopEnv.on = false;
    await expect(refreshHostEnvironment()).resolves.toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('freezes the session date on the first send and keeps it', async () => {
    const sessionId = createChatSession();
    const first = await freezeSessionPromptDate(sessionId);
    expect(first).toBe(localDateYmd());
    writeSessionPromptDate(sessionId, '2026-01-02');
    await expect(freezeSessionPromptDate(sessionId)).resolves.toBe('2026-01-02');
    expect(readSessionPromptDate(sessionId)).toBe('2026-01-02');
  });

  it('puts the frozen date into the prompt snapshot', async () => {
    const sessionId = createChatSession();
    writeSessionPromptDate(sessionId, '2026-03-04');
    await refreshHostEnvironment();
    const env = await hostEnvironmentForPrompt(sessionId, 'agent');
    expect(env?.date).toBe('2026-03-04');
    expect(env?.installedCli).toEqual(['rg', 'git', 'docker']);
    await expect(hostEnvironmentForPrompt(sessionId, 'ask')).resolves.toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

vi.mock('../platform/detect', () => ({ isDesktop: () => true }));
vi.mock('@tauri-apps/api/core', () => {
  let counter = 0;
  return {
    Channel: class {
      onmessage: ((data: ArrayBuffer) => void) | null = null;
    },
    invoke: vi.fn(async (command: string) => {
      if (command === 'terminal_open') return { id: `pty-${++counter}`, inputUrl: '' };
      return undefined;
    }),
  };
});

import { ui } from '../stores/app';
import { activeTerminalId, closeAllTerminals, ensureAgentTerminal, openTerminal } from './sessions';

describe('ensureAgentTerminal', () => {
  beforeEach(async () => {
    await closeAllTerminals();
    ui.update((u) => ({ ...u, terminalVisible: false }));
    activeTerminalId.set(null);
  });

  it('does not open a hidden terminal panel for a background agent command', async () => {
    await ensureAgentTerminal('/proj/hidden');
    expect(get(ui).terminalVisible).toBe(false);
  });

  it('selects the agent tab when no terminal tab is active', async () => {
    ui.update((u) => ({ ...u, terminalVisible: true }));
    const id = await ensureAgentTerminal('/proj/visible');
    expect(get(activeTerminalId)).toBe(id);
    expect(get(ui).terminalVisible).toBe(true);
  });

  it('keeps the user tab selected when the agent terminal already exists', async () => {
    ui.update((u) => ({ ...u, terminalVisible: true }));
    await ensureAgentTerminal('/proj/keep-user');
    const userId = await openTerminal({ kind: 'user', cwd: '/proj/keep-user' });
    expect(get(activeTerminalId)).toBe(userId);

    await ensureAgentTerminal('/proj/keep-user');
    expect(get(activeTerminalId)).toBe(userId);
  });

  it('does not select a newly created agent tab when a user tab is already active', async () => {
    ui.update((u) => ({ ...u, terminalVisible: true }));
    const userId = await openTerminal({ kind: 'user', cwd: '/proj/first-agent' });
    expect(get(activeTerminalId)).toBe(userId);

    const agentId = await ensureAgentTerminal('/proj/first-agent');
    expect(agentId).not.toBe(userId);
    expect(get(activeTerminalId)).toBe(userId);
  });
});

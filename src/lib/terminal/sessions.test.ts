import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

vi.mock('../platform/detect', () => ({ isDesktop: () => true }));
vi.mock('@tauri-apps/api/core', () => {
  let counter = 0;
  return {
    Channel: class {
      onmessage: ((data: ArrayBuffer) => void) | null = null;
    },
    invoke: vi.fn(async () => `pty-${++counter}`),
  };
});

import { ui } from '../stores/app';
import { activeTerminalId, ensureAgentTerminal } from './sessions';

describe('ensureAgentTerminal', () => {
  beforeEach(() => {
    ui.update((u) => ({ ...u, terminalVisible: false }));
    activeTerminalId.set(null);
  });

  it('does not open a hidden terminal panel for a background agent command', async () => {
    await ensureAgentTerminal('/proj/hidden');
    expect(get(ui).terminalVisible).toBe(false);
  });

  it('selects the agent tab when the panel is already visible', async () => {
    ui.update((u) => ({ ...u, terminalVisible: true }));
    const id = await ensureAgentTerminal('/proj/visible');
    expect(get(activeTerminalId)).toBe(id);
    expect(get(ui).terminalVisible).toBe(true);
  });
});

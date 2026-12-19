import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../platform/detect', () => ({ isDesktop: () => true }));

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: ((data: ArrayBuffer) => void) | null = null;
  },
  invoke: (...args: unknown[]) => invoke(...args),
}));

import { peekPendingAgentCommand, runAgentCommand } from './agent-run';
import { closeAllTerminals } from './sessions';

describe('peekPendingAgentCommand', () => {
  beforeEach(async () => {
    invoke.mockReset();
    invoke.mockImplementation(async (command: string) => {
      if (command === 'terminal_open') return { id: 'agent-pty', inputUrl: '' };
      if (command === 'agent_run_command') {
        return {
          output: '',
          stderr: 'running',
          cwd: '/proj',
          exitCode: 0,
          timedOut: false,
          truncated: false,
          stillRunning: true,
          elapsedSec: 60,
        };
      }
      return undefined;
    });
    await closeAllTerminals();
    invoke.mockClear();
  });

  it('does not open a terminal when nothing is running', () => {
    expect(peekPendingAgentCommand('/proj')).toBe('');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('reads the pending command without opening another terminal', async () => {
    await runAgentCommand('/proj', 'laravel new _tmpapp');
    invoke.mockClear();

    expect(peekPendingAgentCommand('/proj')).toBe('laravel new _tmpapp');
    expect(invoke).not.toHaveBeenCalled();
  });
});

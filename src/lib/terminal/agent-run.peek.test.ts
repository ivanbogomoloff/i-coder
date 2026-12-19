import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../platform/detect', () => ({ isDesktop: () => true }));

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: ((data: ArrayBuffer) => void) | null = null;
  },
  invoke: (...args: unknown[]) => invoke(...args),
}));

import {
  cancelPendingAgentCommand,
  peekPendingAgentCommand,
  pollAgentCommand,
  runAgentCommand,
} from './agent-run';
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

  it('cancels on the current run signal and clears the pending command', async () => {
    const first = new AbortController();
    await runAgentCommand('/proj', 'cloud skills:install', 'chat-1', first.signal);
    first.abort();
    await vi.waitFor(() =>
      expect(invoke.mock.calls.some(([name]) => name === 'agent_cancel_command')).toBe(true),
    );
    const firstCancel = invoke.mock.calls.find(([name]) => name === 'agent_cancel_command');
    const runToken = (firstCancel?.[1] as { runToken: string }).runToken;

    invoke.mockImplementation(async (command: string) => {
      if (command === 'agent_poll_command') {
        return {
          output: '',
          stderr: 'running',
          cwd: '/proj',
          exitCode: 0,
          timedOut: false,
          truncated: false,
          stillRunning: true,
          elapsedSec: 90,
        };
      }
      return undefined;
    });
    const second = new AbortController();
    await pollAgentCommand('/proj', 'chat-2', second.signal);
    second.abort();
    await vi.waitFor(() => {
      const cancels = invoke.mock.calls.filter(([name]) => name === 'agent_cancel_command');
      expect(cancels).toHaveLength(2);
      expect((cancels[1]?.[1] as { runToken: string }).runToken).toBe(runToken);
    });
    expect(peekPendingAgentCommand('/proj')).toBe('cloud skills:install');

    const closed = await cancelPendingAgentCommand('/proj');
    expect(closed).toEqual({ command: 'cloud skills:install', cwd: '/proj' });
    expect(peekPendingAgentCommand('/proj')).toBe('');
  });
});

/** Runs one agent command in the agent PTY through the Rust gate (`agent_run_command`). */
import { beginTerminalRun, endTerminalRun } from './approvals';
import { ensureAgentTerminal } from './sessions';

export type AgentRunOutcome = {
  /** Merged stdout and stderr of the shell (PTY). */
  output: string;
  /** Host messages only: refusal, timeout. Empty for a normal run. */
  stderr: string;
  /** Working directory of the shell after the command. */
  cwd: string;
  /** 0 on success; 124 on timeout; 1 when the command was refused and not run. */
  exitCode: number;
  timedOut: boolean;
  truncated: boolean;
};

/** Last known shell cwd per agent terminal. Starts at the project root. */
const cwdByTerminal = new Map<string, string>();

/** Current cwd of the agent terminal for this project root (before the next command). */
export async function agentTerminalCwd(rootPath: string): Promise<string> {
  const terminalId = await ensureAgentTerminal(rootPath);
  return cwdByTerminal.get(terminalId) ?? rootPath;
}

export async function runAgentCommand(
  cwd: string,
  command: string,
  chatSessionId?: string,
  signal?: AbortSignal,
): Promise<AgentRunOutcome> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const terminalId = await ensureAgentTerminal(cwd);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const { invoke } = await import('@tauri-apps/api/core');
  const runToken = crypto.randomUUID();
  beginTerminalRun(terminalId, chatSessionId);
  let settled = false;
  const onAbort = () => {
    if (settled) return;
    void invoke('agent_cancel_command', { sessionId: terminalId, runToken }).catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort);
  try {
    const outcome = await invoke<AgentRunOutcome>('agent_run_command', {
      sessionId: terminalId,
      command,
      runToken,
    });
    cwdByTerminal.set(terminalId, outcome.cwd);
    return outcome;
  } finally {
    settled = true;
    signal?.removeEventListener('abort', onAbort);
    endTerminalRun(terminalId);
  }
}

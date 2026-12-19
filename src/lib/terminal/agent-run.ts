/** Runs one agent command in the agent PTY through the Rust gate (`agent_run_command`). */
import { beginTerminalRun, endTerminalRun } from './approvals';
import { ensureAgentTerminal, findAgentTerminalId } from './sessions';

export type AgentRunOutcome = {
  /** Merged stdout and stderr of the shell (PTY). */
  output: string;
  /** Host messages only: refusal, still running, cancellation. Empty for a normal run. */
  stderr: string;
  /** Working directory of the shell after the command. */
  cwd: string;
  /** 0 on success; 1 when the command was refused and not run. */
  exitCode: number;
  timedOut: boolean;
  truncated: boolean;
  /** Command is still running. The next step is `pollAgentCommand`. */
  stillRunning?: boolean;
  /** Seconds the command has already been running. */
  elapsedSec?: number;
};

type ActiveAgentRun = {
  terminalId: string;
  runToken: string;
  signal?: AbortSignal;
  onAbort: () => void;
};

/** Last known shell cwd per agent terminal. Starts at the project root. */
const cwdByTerminal = new Map<string, string>();
/** Unfinished command per agent terminal: Stop still cancels it between polls. */
const activeByTerminal = new Map<string, ActiveAgentRun>();
/** Last command text, so a poll result can name the same command. */
const commandByTerminal = new Map<string, string>();

/** Current cwd of the agent terminal for this project root (before the next command). */
export async function agentTerminalCwd(rootPath: string): Promise<string> {
  const terminalId = await ensureAgentTerminal(rootPath);
  return cwdByTerminal.get(terminalId) ?? rootPath;
}

/** Command currently waiting for `<poll_command/>`, if any. */
export async function pendingAgentCommand(rootPath: string): Promise<string> {
  const terminalId = await ensureAgentTerminal(rootPath);
  return commandByTerminal.get(terminalId) ?? '';
}

/** Same as `pendingAgentCommand`, but does not open an agent terminal. */
export function peekPendingAgentCommand(rootPath: string): string {
  const terminalId = findAgentTerminalId(rootPath);
  if (!terminalId) return '';
  return commandByTerminal.get(terminalId) ?? '';
}

function finishActiveRun(terminalId: string): void {
  const active = activeByTerminal.get(terminalId);
  if (!active) {
    endTerminalRun(terminalId);
    return;
  }
  active.signal?.removeEventListener('abort', active.onAbort);
  activeByTerminal.delete(terminalId);
  commandByTerminal.delete(terminalId);
  endTerminalRun(terminalId);
}

function rememberOutcome(terminalId: string, outcome: AgentRunOutcome): void {
  cwdByTerminal.set(terminalId, outcome.cwd);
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
  const onAbort = () => {
    void invoke('agent_cancel_command', { sessionId: terminalId, runToken }).catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort);
  try {
    const outcome = await invoke<AgentRunOutcome>('agent_run_command', {
      sessionId: terminalId,
      command,
      runToken,
    });
    rememberOutcome(terminalId, outcome);
    if (outcome.stillRunning) {
      commandByTerminal.set(terminalId, command);
      activeByTerminal.set(terminalId, { terminalId, runToken, signal, onAbort });
      return outcome;
    }
    return outcome;
  } finally {
    if (!activeByTerminal.has(terminalId)) {
      signal?.removeEventListener('abort', onAbort);
      endTerminalRun(terminalId);
    }
  }
}

/** Wait up to 30 seconds for the command that is already running. Does not start a new shell command. */
export async function pollAgentCommand(
  cwd: string,
  chatSessionId?: string,
  signal?: AbortSignal,
): Promise<AgentRunOutcome> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const terminalId = await ensureAgentTerminal(cwd);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const { invoke } = await import('@tauri-apps/api/core');
  const active = activeByTerminal.get(terminalId);
  const runToken = active?.runToken ?? crypto.randomUUID();
  if (!active) beginTerminalRun(terminalId, chatSessionId);
  const onAbort =
    active?.onAbort ??
    (() => {
      void invoke('agent_cancel_command', { sessionId: terminalId, runToken }).catch(() => undefined);
    });
  if (!active) signal?.addEventListener('abort', onAbort);
  try {
    const outcome = await invoke<AgentRunOutcome>('agent_poll_command', {
      sessionId: terminalId,
      runToken,
    });
    rememberOutcome(terminalId, outcome);
    if (outcome.stillRunning) {
      if (!active) {
        activeByTerminal.set(terminalId, { terminalId, runToken, signal, onAbort });
      }
      return outcome;
    }
    finishActiveRun(terminalId);
    return outcome;
  } catch (error) {
    finishActiveRun(terminalId);
    throw error;
  } finally {
    if (!activeByTerminal.has(terminalId) && !active) {
      signal?.removeEventListener('abort', onAbort);
      endTerminalRun(terminalId);
    }
  }
}

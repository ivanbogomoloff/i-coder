/**
 * Pending approval requests for risky agent commands. The Rust gate emits
 * `terminal-approval-request`; the chat renders a card and answers via `terminal_approval_respond`.
 */
import { get, writable } from 'svelte/store';

export type TerminalApprovalRequest = {
  id: string;
  /** PTY session id of the agent terminal. */
  sessionId: string;
  command: string;
  reasons: string[];
};

export type PendingTerminalApproval = TerminalApprovalRequest & {
  /** Chat session whose agent run is waiting for this approval, when known. */
  chatSessionId: string | null;
};

export const terminalApprovals = writable<PendingTerminalApproval[]>([]);

/** PTY id -> chat session id that is currently running a command there. */
const chatByTerminal = new Map<string, string>();

export function beginTerminalRun(terminalId: string, chatSessionId: string | undefined): void {
  if (chatSessionId) chatByTerminal.set(terminalId, chatSessionId);
}

export function endTerminalRun(terminalId: string): void {
  chatByTerminal.delete(terminalId);
}

export function addTerminalApproval(request: TerminalApprovalRequest): void {
  const chatSessionId = chatByTerminal.get(request.sessionId) ?? null;
  terminalApprovals.update((list) => [
    ...list.filter((a) => a.id !== request.id),
    { ...request, chatSessionId },
  ]);
}

export async function respondTerminalApproval(id: string, approved: boolean): Promise<void> {
  terminalApprovals.update((list) => list.filter((a) => a.id !== id));
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('terminal_approval_respond', { id, approved }).catch(() => undefined);
}

/** Denies every approval that belongs to a chat session whose run was stopped. */
export function cancelTerminalApprovalsForSession(chatSessionId: string): void {
  for (const approval of get(terminalApprovals)) {
    if (approval.chatSessionId === chatSessionId) void respondTerminalApproval(approval.id, false);
  }
}

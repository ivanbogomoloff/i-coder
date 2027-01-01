import { LOOP_WARN_EN, LOOP_WARN_RU } from './step-ledger';

/** Internal tool names for text the agent loop sends back to the model. */
export const LOOP_FEEDBACK_TOOL_NAMES = ['loop_refuse', 'loop_warn', 'loop_feedback'] as const;

/** True when the stored text is a loop instruction for the model, not a tool outcome. */
export function isLoopModelFeedback(content: string | undefined): boolean {
  const text = content?.trim() ?? '';
  if (!text) return false;
  if (/\[SYSTEM WARNING:\s*LOOP DETECTED\]/i.test(text)) return true;
  return text === LOOP_WARN_RU || text === LOOP_WARN_EN;
}

/** True when a command result is a real host `<tool_response>`, not loop feedback. */
export function isAppliedCommandContent(content: string | undefined): boolean {
  const raw = content?.trim() ?? '';
  if (!raw || isLoopModelFeedback(raw)) return false;
  return /<tool_response[\s>]/i.test(raw);
}

const EDIT_ACTION_NAMES = new Set([
  'create_file',
  'edit_file',
  'edit_script',
  'write_file',
  'apply_patch',
  'delete_file',
  'delete_directory',
  'rename_file',
]);

/** True when the loop refused this edit or command and the host never applied it. */
export function loopRefusedAction(
  actionName: string,
  path: string | undefined,
  resultContent: string | undefined,
  turn: { role: string; toolName?: string; toolPath?: string; content: string }[],
): boolean {
  if (actionName !== 'run_command' && !EDIT_ACTION_NAMES.has(actionName)) return false;
  if (isLoopModelFeedback(resultContent)) return true;
  if (resultContent?.trim()) return false;
  return turn.some((message) => {
    if (message.role !== 'tool') return false;
    if (message.toolName !== 'loop_refuse' && !isLoopModelFeedback(message.content)) return false;
    if (path) return message.toolPath === path || message.content.includes(path);
    return message.content.includes(`Error (${actionName}`);
  });
}

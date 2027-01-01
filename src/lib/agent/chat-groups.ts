import type { ChatMessage } from '../types';
import { formatChatErrorCode, providerChatErrorShowsCode } from '../llm/client';
import { formatAskAnswersForCopy } from '../chat/answer-options';
import { hasDoneTag, parseDisplaySegments } from './display-segments';
import { stripCodeIndexBlocks } from './code-index-block';
import {
  isAppliedCommandContent,
  isLoopModelFeedback,
  LOOP_FEEDBACK_TOOL_NAMES,
} from './loop-feedback';

/** Tool names that are agent loop feedback, not user-facing tool results. */
export const INTERNAL_TOOL_NAMES = new Set([
  'nudge',
  'plan_write_blocked',
  'plan_create_missing',
  'write_fail_recovery',
  ...LOOP_FEEDBACK_TOOL_NAMES,
]);

export type DisplayGroup =
  | { type: 'single'; message: ChatMessage }
  | { type: 'answer'; messages: ChatMessage[]; streamAttached?: boolean; unfinished?: boolean };

export function isFinalAssistantMessage(m: ChatMessage): boolean {
  return m.role === 'assistant' && (!!m.final || hasDoneTag(m.content));
}

/** Last applied shell result in the turn is still `<status>running</status>`. */
export function turnCommandStillRunning(turn: ChatMessage[]): boolean {
  for (let i = turn.length - 1; i >= 0; i--) {
    const message = turn[i];
    if (message.role !== 'tool') continue;
    if (message.toolName !== 'run_command' && message.toolName !== 'poll_command') continue;
    if (!isAppliedCommandContent(message.content)) continue;
    return /<status>\s*running\s*<\/status>/i.test(message.content);
  }
  return false;
}

/**
 * A `<done />` closes the turn, except when the loop stored it without `final`
 * because the shell command is still running.
 */
function turnHasFinalReply(turn: ChatMessage[]): boolean {
  if (turnCommandStillRunning(turn)) return false;
  return turn.some(isFinalAssistantMessage);
}

export function isInternalToolMessage(m: ChatMessage): boolean {
  if (m.role !== 'tool') return false;
  if (m.toolName && INTERNAL_TOOL_NAMES.has(m.toolName)) return true;
  return isLoopModelFeedback(m.content);
}

function turnHasActivity(turn: ChatMessage[]): boolean {
  for (const message of turn) {
    if (message.role === 'tool' && !isInternalToolMessage(message)) return true;
    if (message.role !== 'assistant') continue;
    if (parseDisplaySegments(message.content).some((segment) => segment.kind === 'action')) return true;
  }
  return false;
}

/** Actions, tool results, or a thought/text reply that should stay on screen. */
function turnHasVisibleSteps(turn: ChatMessage[]): boolean {
  if (turnHasActivity(turn)) return true;
  for (const message of turn) {
    if (message.role !== 'assistant') continue;
    if (
      parseDisplaySegments(message.content).some(
        (segment) =>
          (segment.kind === 'thought' || segment.kind === 'text') && segment.body.trim(),
      )
    ) {
      return true;
    }
  }
  return false;
}

/** Trailing loop feedback after a finished reply stays outside the answer card. */
function peelTrailingInternal(turn: ChatMessage[]): {
  kept: ChatMessage[];
  trailing: ChatMessage[];
} {
  let end = turn.length;
  while (end > 0 && isInternalToolMessage(turn[end - 1])) end--;
  return { kept: turn.slice(0, end), trailing: turn.slice(end) };
}

/** Last user message whose turn has no final (`<done />`) assistant reply. */
export function isRetryableUserTurn(messages: ChatMessage[], userMsgId: string): boolean {
  const idx = messages.findIndex((message) => message.id === userMsgId && message.role === 'user');
  if (idx < 0) return false;
  const rest = messages.slice(idx + 1);
  if (rest.some((message) => message.role === 'user')) return false;
  if (!turnCommandStillRunning(rest) && rest.some(isFinalAssistantMessage)) return false;
  const last = messages.at(-1);
  // An error card already has its own retry. A finished turn is not retryable.
  if (last?.role === 'error') return false;
  return true;
}

/**
 * Group chat history for UI: when a user→assistant/tool turn contains a
 * final (<done />) assistant reply, collapse that turn into one answer card.
 * A following error of any kind, or a stopped last turn, keeps the unfinished
 * activity as one card, including internal tool feedback in that turn.
 * After a finished reply, trailing nudges stay as separate singles.
 *
 * @param streamIsFinal — when true and the last turn has no done yet, treat
 *   trailing assistant/tool steps as part of the streaming final answer card.
 */
export function groupMessagesForDisplay(
  messages: ChatMessage[],
  streamIsFinal = false,
): DisplayGroup[] {
  const groups: DisplayGroup[] = [];
  let i = 0;

  while (i < messages.length) {
    const m = messages[i];

    if (m.role === 'user' || m.role === 'error' || m.role === 'system') {
      groups.push({ type: 'single', message: m });
      i++;
      continue;
    }

    // Collect a turn of assistant + tool messages, including internal feedback.
    const turn: ChatMessage[] = [];
    while (i < messages.length) {
      const cur = messages[i];
      if (cur.role === 'user' || cur.role === 'error' || cur.role === 'system') break;
      if (cur.role === 'assistant' || cur.role === 'tool') {
        turn.push(cur);
        i++;
        continue;
      }
      break;
    }

    if (!turn.length) continue;

    const hasFinal = turnHasFinalReply(turn);
    const next = messages[i];
    const errorStop = next?.role === 'error';
    const isLastTurn = i >= messages.length;
    const attachStream = streamIsFinal && isLastTurn && !hasFinal && !errorStop;
    const unfinishedStop = !hasFinal && turnHasVisibleSteps(turn);

    // Any error after the turn keeps the whole step card, even if a reply
    // already contained <done /> and the loop continued afterwards.
    if (errorStop) {
      groups.push({ type: 'answer', messages: turn, unfinished: true });
    } else if (hasFinal || attachStream) {
      const { kept, trailing } = peelTrailingInternal(turn);
      groups.push({
        type: 'answer',
        messages: kept.length ? kept : turn,
        ...(attachStream ? { streamAttached: true } : {}),
      });
      for (const msg of trailing) {
        groups.push({ type: 'single', message: msg });
      }
    } else if (unfinishedStop && isLastTurn) {
      groups.push({ type: 'answer', messages: turn, unfinished: true });
    } else {
      for (const msg of turn) {
        groups.push({ type: 'single', message: msg });
      }
    }
  }

  return groups;
}

/** Text for clipboard: one "ответ:" block for answer groups. */
export function formatHistoryFromGroups(
  groups: DisplayGroup[],
  toolLabel: (name?: string, content?: string) => string,
): string {
  return groups
    .map((g) => {
      if (g.type === 'single') {
        return formatSingleMessage(g.message, toolLabel);
      }
      const body = g.messages
        .map((m) => formatMessageBody(m, toolLabel))
        .filter(Boolean)
        .join('\n\n');
      return `ответ:\n${body}`;
    })
    .filter(Boolean)
    .join('\n\n');
}

function formatSingleMessage(
  m: ChatMessage,
  toolLabel: (name?: string, content?: string) => string,
): string {
  if (m.role === 'user') return `Вы:\n${m.displayContent ?? stripCodeIndexBlocks(m.content)}`;
  if (m.role === 'error') {
    const body = providerChatErrorShowsCode(m)
      ? `${formatChatErrorCode(m.errorTraceId)}\n${m.content}`
      : m.content;
    return `Ошибка:\n${body}`;
  }
  if (m.role === 'tool') return `${toolLabel(m.toolName, m.content)}:\n${m.content}`;
  if (m.role === 'assistant') {
    const label = isFinalAssistantMessage(m) ? 'ответ' : 'ИИ кодер';
    return `${label}:\n${formatAskAnswersForCopy(m.content)}`;
  }
  return `${m.role}:\n${m.content}`;
}

function formatMessageBody(
  m: ChatMessage,
  toolLabel: (name?: string, content?: string) => string,
): string {
  if (m.role === 'tool') return `${toolLabel(m.toolName, m.content)}:\n${m.content}`;
  if (m.role === 'assistant') return formatAskAnswersForCopy(m.content);
  return m.content;
}

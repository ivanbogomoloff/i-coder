import type { ChatMessage } from '../types';
import { isFinalAssistantMessage, isInternalToolMessage } from './chat-groups';
import type { DisplaySegment } from './display-segments';

export type AnswerDisplayItem =
  | { kind: 'thought'; body: string; key: string }
  | { kind: 'text'; body: string; key: string; finalBody?: boolean }
  | {
      kind: 'action';
      seg: Extract<DisplaySegment, { kind: 'action' }>;
      result?: ChatMessage;
      /** `createdAt` of the assistant message that emitted this action. */
      createdAt?: number;
      key: string;
    }
  | { kind: 'tool'; message: ChatMessage; key: string };

type SegmentsFor = (m: ChatMessage) => DisplaySegment[];

function toolMentionsPath(content: string, path: string): boolean {
  return content.includes(path);
}

/**
 * Pick the best unused tool for an action: prefer same toolName + path in
 * content, otherwise FIFO by toolName.
 */
function claimToolResult(
  tools: ChatMessage[],
  used: Set<string>,
  actionName: string,
  path?: string,
): ChatMessage | undefined {
  const candidates = tools.filter(
    (t) => !used.has(t.id) && t.toolName === actionName,
  );
  if (!candidates.length) return undefined;

  if (path) {
    const byPath = candidates.find((t) => toolMentionsPath(t.content, path));
    if (byPath) {
      used.add(byPath.id);
      return byPath;
    }
  }

  const first = candidates[0];
  used.add(first.id);
  return first;
}

/**
 * Flatten answer-card messages into display items, pairing each action segment
 * with its tool result so they render adjacent (result pulled up to the call).
 * Does not mutate message store / LLM history order.
 */
export function buildAnswerDisplayItems(
  messages: ChatMessage[],
  segmentsFor: SegmentsFor,
): AnswerDisplayItem[] {
  const tools = messages.filter(
    (m) => m.role === 'tool' && !isInternalToolMessage(m),
  );
  const used = new Set<string>();
  const items: AnswerDisplayItem[] = [];
  let seq = 0;

  for (const m of messages) {
    if (m.role === 'assistant') {
      const segs = segmentsFor(m);
      const finalBody = isFinalAssistantMessage(m);
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        const key = `${m.id}:${seq++}`;
        if (seg.kind === 'thought') {
          items.push({ kind: 'thought', body: seg.body, key });
        } else if (seg.kind === 'text') {
          items.push({ kind: 'text', body: seg.body, key, finalBody });
        } else if (seg.kind === 'action') {
          const result = claimToolResult(tools, used, seg.name, seg.path);
          items.push({ kind: 'action', seg, result, createdAt: m.createdAt, key });
        }
        // skip done
      }
      continue;
    }

    if (m.role === 'tool') {
      if (isInternalToolMessage(m) || used.has(m.id)) continue;
      used.add(m.id);
      items.push({ kind: 'tool', message: m, key: m.id });
    }
  }

  return items;
}

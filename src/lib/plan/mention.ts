import type { ChatMention } from '../stores/composer';

/** Longest plan snapshot stored on a badge. Line-range badges re-read the plan at send time. */
export const PLAN_MENTION_MAX_CHARS = 20_000;

/** Path of a plan badge. The plan is not a project file. */
export const PLAN_MENTION_PATH = 'план';

const CUT_MARK = '\n…[обрезано]';

export function planWholeMention(): ChatMention {
  return { kind: 'plan', path: PLAN_MENTION_PATH };
}

export function planLinesMention(startLine: number, endLine: number): ChatMention {
  const start = Math.min(startLine, endLine);
  const end = Math.max(startLine, endLine);
  return { kind: 'plan', path: PLAN_MENTION_PATH, startLine: start, endLine: end };
}

/** Lines of the plan markdown. Without a range, the whole plan. Out-of-range start is empty. */
export function slicePlanLines(markdown: string, startLine?: number, endLine?: number): string {
  if (startLine == null || endLine == null) return markdown;
  const lines = markdown.split('\n');
  const start = Math.floor(startLine);
  const end = Math.floor(endLine);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || start > lines.length) return '';
  const last = Math.min(lines.length, Math.max(start, end));
  return lines.slice(start - 1, last).join('\n');
}

function lineRangeAt(markdown: string, index: number, length: number): { startLine: number; endLine: number } {
  const startLine = markdown.slice(0, index).split('\n').length;
  const endLine = markdown.slice(0, index + length).split('\n').length;
  return { startLine, endLine: Math.max(startLine, endLine) };
}

function planTextSnapshot(text: string): ChatMention {
  const body =
    text.length > PLAN_MENTION_MAX_CHARS ? `${text.slice(0, PLAN_MENTION_MAX_CHARS)}${CUT_MARK}` : text;
  return { kind: 'plan', path: PLAN_MENTION_PATH, text: body };
}

/**
 * Rendered selection. A fragment that occurs once becomes a line range (re-read at send).
 * Anything else is a text snapshot. An empty selection is the whole plan.
 */
export function planChatMention(markdown: string, selected: string): ChatMention {
  const needle = selected.replace(/\u00a0/g, ' ').replace(/\r\n/g, '\n').trim();
  if (!needle) return planWholeMention();
  const first = markdown.indexOf(needle);
  if (first >= 0 && markdown.indexOf(needle, first + needle.length) < 0) {
    const range = lineRangeAt(markdown, first, needle.length);
    return planLinesMention(range.startLine, range.endLine);
  }
  return planTextSnapshot(needle);
}

/** Body that goes to the model. A text snapshot is used only when the badge has no line range. */
export function planMentionBody(
  mention: { text?: string; startLine?: number; endLine?: number },
  markdown: string,
): string {
  const hasLines = mention.startLine != null && mention.endLine != null;
  if (!hasLines && mention.text) return mention.text;
  return slicePlanLines(markdown, mention.startLine, mention.endLine);
}

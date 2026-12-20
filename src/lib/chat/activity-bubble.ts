import type { ChatMessage } from '../types';
import type { DisplaySegment } from '../agent/display-segments';
import { dbQueryText, searchQueryLabel } from '../agent/display-segments';
import { agentTurnDiff } from '../agent/agent-review';
import { lineChangeCounts } from '../git/line-diff';
import { unifiedDiff } from '../git/unified-diff';

export const ACTIVITY_PREVIEW_LINES = 6;
/** Approximate wrap width of the activity preview at chat-panel size. */
export const ACTIVITY_PREVIEW_WRAP_CHARS = 72;

export type ActivityAction = Extract<DisplaySegment, { kind: 'action' }>;

/** Positive finite wall time. `0` is the live-stream placeholder and is ignored. */
export function validActivityTime(ts: number | undefined): ts is number {
  return ts != null && Number.isFinite(ts) && ts > 0;
}

/** Tool result time wins: that is when the edit or command actually ran. */
export function activityActionTime(
  resultAt: number | undefined,
  assistantAt: number | undefined,
): number | undefined {
  if (validActivityTime(resultAt)) return resultAt;
  if (validActivityTime(assistantAt)) return assistantAt;
  return undefined;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Always `DD.MM HH:MM:SS`, including today, so two runs in the same minute stay distinct. */
export function formatActivityTime(ts: number | undefined): string | null {
  if (!validActivityTime(ts)) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatActivityTimeTitle(ts: number | undefined, localeTag: string): string {
  if (!validActivityTime(ts)) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(localeTag);
}

export type DiffPreviewRow = {
  kind: 'add' | 'del' | 'ctx' | 'meta';
  text: string;
  line?: number;
};

export type EditPreview = {
  added: number;
  deleted: number;
  rows: DiffPreviewRow[];
  fallback: string;
};

/** Full shell text of a run_command, without XML wrapping or a truncated first line. */
export function commandText(seg: ActivityAction): string {
  const body = seg.body.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  if (body.trim()) return body;
  return (seg.path ?? '').trim();
}

function decodeCdata(value: string): string {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/\]\]>/g, '');
}

function tagText(source: string, tag: string): string {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(source);
  return match ? decodeCdata(match[1]).replace(/^\n/, '').replace(/\n$/, '') : '';
}

/** True when the host returned a still-running command, not a finished exit. */
export function commandStillRunning(content: string | undefined): boolean {
  return /<status>\s*running\s*<\/status>/i.test(content ?? '');
}

/** Visible stdout/stderr of a command result, without the tool_response wrapper. */
export function commandOutput(content: string | undefined): string {
  const raw = content?.trim() ?? '';
  if (!raw) return '';
  if (!/<tool_response[\s>]/i.test(raw)) return raw;
  const stdout = tagText(raw, 'stdout');
  const stderr = tagText(raw, 'stderr');
  const exit = tagText(raw, 'exit_code');
  if (commandStillRunning(raw)) return stdout.trim();
  const parts = [stdout, stderr].filter((part) => part.trim());
  if (exit && exit !== '0') parts.push(`exit ${exit}`);
  return parts.join('\n').trim();
}

export function lineCount(text: string): number {
  if (!text) return 0;
  return text.split('\n').length;
}

/** Visual lines after wrapping long rows, so a one-paragraph page still overflows the preview. */
export function previewLineCount(
  text: string,
  wrapChars = ACTIVITY_PREVIEW_WRAP_CHARS,
): number {
  if (!text) return 0;
  const width = Math.max(1, wrapChars);
  return text.split('\n').reduce((sum, line) => {
    if (!line) return sum + 1;
    return sum + Math.max(1, Math.ceil(line.length / width));
  }, 0);
}

export function needsBubbleExpand(parts: string[], limit = ACTIVITY_PREVIEW_LINES): boolean {
  return parts.reduce((sum, part) => sum + previewLineCount(part), 0) > limit;
}

function parseUnifiedRows(diff: string): DiffPreviewRow[] {
  const rows: DiffPreviewRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const line of diff.split('\n')) {
    if (
      line.startsWith('diff --git') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line === '(без изменений)'
    ) {
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      rows.push({ kind: 'meta', text: line });
      continue;
    }
    if (line.startsWith('+')) {
      rows.push({ kind: 'add', text: line.slice(1), line: newLine });
      newLine += 1;
      continue;
    }
    if (line.startsWith('-')) {
      rows.push({ kind: 'del', text: line.slice(1), line: oldLine });
      oldLine += 1;
      continue;
    }
    const text = line.startsWith(' ') ? line.slice(1) : line;
    rows.push({ kind: 'ctx', text, line: newLine || oldLine });
    if (oldLine) oldLine += 1;
    if (newLine) newLine += 1;
  }
  return rows;
}

function createdRows(text: string): DiffPreviewRow[] {
  return text.split('\n').map((line, index) => ({
    kind: 'add' as const,
    text: line,
    line: index + 1,
  }));
}

/** Diff or file body for an edit bubble. Turn snapshot wins when it is still in memory. */
export function editPreview(
  seg: ActivityAction,
  turnId: string,
): EditPreview {
  const path = seg.path ?? '';
  const snapshot = path && turnId ? agentTurnDiff(turnId, path) : null;
  if (snapshot) {
    const counts = lineChangeCounts(snapshot.before, snapshot.after);
    if (!snapshot.before && snapshot.after) {
      return {
        added: counts.added,
        deleted: counts.deleted,
        rows: createdRows(snapshot.after),
        fallback: snapshot.after,
      };
    }
    return {
      added: counts.added,
      deleted: counts.deleted,
      rows: parseUnifiedRows(unifiedDiff(path, snapshot.before, snapshot.after)),
      fallback: snapshot.after,
    };
  }
  const body = seg.body.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  if (seg.name === 'create_file' && body) {
    const counts = lineChangeCounts('', body);
    return { added: counts.added, deleted: 0, rows: createdRows(body.replace(/\n$/, '')), fallback: body };
  }
  return { added: 0, deleted: 0, rows: [], fallback: body };
}

function withResult(payload: string, result?: ChatMessage): string {
  const outcome = result?.content?.trim() ?? '';
  if (payload && outcome) return `${payload}\n\n${outcome}`;
  return payload || outcome;
}

/** Clean payload for research, browser, SQL and MCP bubbles. */
export function otherActionText(seg: ActivityAction, result?: ChatMessage): string {
  if (seg.name === 'run_command') return commandText(seg);
  if (seg.name === 'db') return withResult(dbQueryText(seg.attrs, seg.body), result);
  if (seg.name === 'search_code') {
    const search = searchQueryLabel(seg.attrs);
    return withResult(search.title || search.query || seg.path || '', result);
  }
  const body = seg.body.replace(/^\r?\n/, '').replace(/\r?\n$/, '').trim();
  if (seg.name === 'fetch_page_text') return withResult(body, result);
  const head = (seg.path ?? '').trim();
  return withResult([head, body].filter(Boolean).join('\n'), result);
}

export function actionLang(seg: ActivityAction): string {
  if (seg.name === 'run_command') return 'bash';
  if (seg.name === 'db') return 'sql';
  const path = seg.path ?? '';
  const ext = path.includes('.') ? path.split('.').pop() ?? '' : '';
  return ext || 'txt';
}

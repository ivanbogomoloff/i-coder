import { tr } from '../i18n';
import { RUN_COMMAND_NAME, decodeXmlEntities, scanRunCommand } from './run-command-scan';
import { rewriteDsmlCalls } from './dsml';

export type DisplaySegment =
  | { kind: 'thought'; body: string }
  | {
      kind: 'action';
      name: string;
      path?: string;
      attrs: string;
      body: string;
      selfClosing: boolean;
      /** True when the closing tag was missing (streaming / truncated). */
      incomplete?: boolean;
    }
  | { kind: 'done' }
  | { kind: 'context_tag'; body: string }
  | { kind: 'text'; body: string };

const TAG_NAMES =
  'thought|create_file|edit_file|edit_script|read_file|search_code|list_directory|delete_directory|delete_file|rename_file|http_request|db|web_search|fetch_page_text|use_mcp_tool|browser_navigate|browser_snapshot|browser_click|browser_type|browser_key|browser_scroll|switch_mode|poll_command|start_stage|complete_stage|done|context_tag|plan_questions';

/** A line that is only a protocol closing tag. The paired or self-closing tag was already consumed. */
const ORPHAN_CLOSE_LINE = new RegExp(
  `^[ \\t]*</(?:${TAG_NAMES})>[ \\t]*(?:\\r?\\n|$)`,
  'gim',
);

/** Closed tags: self-closing or paired. */
const CLOSED_RE = new RegExp(
  `<(${TAG_NAMES})\\b([^>]*?)(?:\\s*\\/>|>([\\s\\S]*?)<\\/\\1>)`,
  'gi',
);

const DONE_RE = /<done\b[^>]*\/\s*>|<done\b[^>]*>\s*<\/done>/i;

export function hasDoneTag(raw: string): boolean {
  return DONE_RE.test(raw);
}

/** True when the reply has user-facing prose outside protocol tags. */
export function hasPlainTextReport(raw: string): boolean {
  return parseDisplaySegments(raw).some((s) => s.kind === 'text' && s.body.trim());
}

/**
 * For final (<done />) replies: hide thought blocks.
 * If there is no plain-text body and no file actions, promote thought content
 * to a text segment so the answer card is not empty. A thought next to actions
 * is an intention, not the completion report.
 */
export function segmentsForFinalReply(segments: DisplaySegment[]): DisplaySegment[] {
  const thoughts: string[] = [];
  const rest: DisplaySegment[] = [];
  for (const seg of segments) {
    if (seg.kind === 'thought') {
      if (seg.body.trim()) thoughts.push(seg.body.trim());
      continue;
    }
    if (seg.kind === 'context_tag') continue;
    rest.push(seg);
  }
  const hasActions = rest.some((s) => s.kind === 'action');
  if (rest.some((s) => s.kind === 'text') || !thoughts.length || hasActions) {
    return rest;
  }
  return [{ kind: 'text', body: thoughts.join('\n\n') }, ...rest];
}

function attrValue(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"|\\b${name}\\s*=\\s*'([^']*)'`);
  const m = re.exec(attrs);
  if (!m) return undefined;
  return m[1] ?? m[2] ?? undefined;
}

/** Root listing (`""`, `.`, `./`) is shown as `./` so the explore card is not an empty folder icon. */
function directoryDisplayPath(attrs: string): string {
  const raw = attrValue(attrs, 'path') ?? '';
  const normalized = raw.trim().replace(/\\/g, '/');
  if (!normalized || normalized === '.' || normalized === './') return './';
  return raw;
}

/** Full SQL of a `<db>` tag: the query attribute, otherwise the tag body. Not truncated. */
export function dbQueryText(attrs: string, body: string): string {
  const fromAttr = attrValue(attrs, 'query');
  if (fromAttr != null && fromAttr.trim()) return decodeXmlEntities(fromAttr).trim();
  return body.replace(/^\r?\n/, '').replace(/\r?\n$/, '').trim();
}

/** Visible search row: the query, with the path filter kept for the tooltip. */
export function searchQueryLabel(attrs: string, body = ''): { query: string; title: string } {
  const fromBody = decodeXmlEntities(body.replace(/^\r?\n/, '').replace(/\r?\n$/, '')).trim();
  const fromAttr = decodeXmlEntities(attrValue(attrs, 'query') ?? '').trim();
  const query = fromBody || fromAttr;
  const filter = decodeXmlEntities(attrValue(attrs, 'path_filter') ?? '').trim();
  const title = [query, filter].filter(Boolean).join(' · ');
  return { query, title };
}

function pathFromAttrs(attrs: string): string | undefined {
  const path =
    attrValue(attrs, 'path') ??
    attrValue(attrs, 'path_filter') ??
    attrValue(attrs, 'query') ??
    attrValue(attrs, 'url');
  if (path != null) return path;
  const from = attrValue(attrs, 'from');
  const to = attrValue(attrs, 'to');
  if (from != null && to != null) return `${from} → ${to}`;
  return undefined;
}

/** Harmony/Cursor control tokens and chat-template fragments are not user text. */
function isLeakedControlText(text: string): boolean {
  if (/<\|[^|>]*\|>/.test(text)) return true;
  return /<\/?assistant(?![a-zA-Z0-9_-])/.test(text);
}

function stripOrphanClosingTags(text: string): string {
  ORPHAN_CLOSE_LINE.lastIndex = 0;
  return text.replace(ORPHAN_CLOSE_LINE, '');
}

function pushText(segments: DisplaySegment[], text: string) {
  const cleaned = stripOrphanClosingTags(text);
  if (!cleaned.trim()) return;
  if (isLeakedControlText(cleaned)) return;
  segments.push({ kind: 'text', body: cleaned });
}

/**
 * Start of a streaming, not yet closed `</tag` prefix at the end of `text`, or -1.
 * `</`, `</read` and `</read_file` (no `>`) are hidden so the closer does not flash.
 */
function partialClosingTagStart(text: string): number {
  const lt = text.lastIndexOf('<');
  if (lt < 0 || text.indexOf('>', lt) >= 0) return -1;
  const typed = text.slice(lt + 1);
  if (!typed.startsWith('/') || typed.includes('\n')) return -1;
  const rawName = typed.slice(1);
  if (rawName.trimStart() !== rawName) return -1;
  const name = rawName.replace(/[ \t]+$/, '').toLowerCase();
  if (!/^[a-z0-9_-]*$/.test(name)) return -1;
  if (name.length === 0) return lt;
  return TAG_NAMES.split('|').some((tag) => tag.startsWith(name)) ? lt : -1;
}

/** First closing tag in `after`, when it closes a different protocol tag. */
function mismatchedClose(name: string, after: string): { index: number; length: number } | null {
  const re = new RegExp(`</(${TAG_NAMES})>`, 'i');
  const found = re.exec(after);
  if (!found || found[1].toLowerCase() === name) return null;
  return { index: found.index, length: found[0].length };
}

const BROKEN_WRITE_TAGS = new Set([
  'create_file',
  'edit_file',
  'edit_script',
  'delete_file',
  'delete_directory',
  'rename_file',
]);

/**
 * Turn gap text into segments. A write tag closed by the wrong tag, or left
 * open, stays an incomplete action so its body is not shown as the user answer.
 * `atEnd` is the unmatched suffix of the reply: an open protocol tag there is
 * still streaming. Inside a gap, only broken write tags are swallowed.
 */
function pushGap(segments: DisplaySegment[], text: string, atEnd: boolean) {
  if (!text) return;
  const openRe = new RegExp(`<(${TAG_NAMES})\\b([^>]*)>`, 'gi');
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(text)) !== null) {
    const rawAttrs = m[2] ?? '';
    if (/\/\s*$/.test(rawAttrs)) continue;
    const name = m[1].toLowerCase();
    const afterStart = m.index + m[0].length;
    const after = text.slice(afterStart);
    const sameClose = new RegExp(`</${name}>`, 'i').exec(after);
    const wrong = mismatchedClose(name, after);
    if (sameClose && (!wrong || sameClose.index < wrong.index)) continue;

    const mismatchedWrite =
      BROKEN_WRITE_TAGS.has(name) && !!wrong && (!sameClose || wrong.index < sameClose.index);
    const unclosed = !sameClose && !wrong;
    if (!mismatchedWrite && !(unclosed && (BROKEN_WRITE_TAGS.has(name) || atEnd))) continue;

    pushText(segments, text.slice(cursor, m.index));
    if (name === 'done') return;
    if (mismatchedWrite && wrong) {
      segments.push(
        toSegment(name, rawAttrs.trim(), after.slice(0, wrong.index), false, true),
      );
      cursor = afterStart + wrong.index + wrong.length;
      openRe.lastIndex = cursor;
      continue;
    }
    segments.push(toSegment(name, rawAttrs.trim(), after, false, true));
    return;
  }
  const tail = text.slice(cursor);
  const partial = new RegExp(`<(${TAG_NAMES})\\b[^>]*$`, 'i').exec(tail);
  if (partial && partial.index !== undefined) {
    pushText(segments, tail.slice(0, partial.index));
    return;
  }
  // Unclosed control-token prefix and a half-written closing tag must not flash in chat.
  if (atEnd) {
    const closePartial = partialClosingTagStart(tail);
    if (closePartial >= 0) {
      pushText(segments, tail.slice(0, closePartial));
      return;
    }
    const controlPartial = /<\|[^>]*$|<\/?assistant(?![a-zA-Z0-9_-])[^>]*$/.exec(tail);
    if (controlPartial && controlPartial.index !== undefined) {
      pushText(segments, tail.slice(0, controlPartial.index));
      return;
    }
  }
  pushText(segments, tail);
}

function innerTagText(body: string, tag: string): string {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(body);
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

function toSegment(
  name: string,
  attrs: string,
  body: string,
  selfClosing: boolean,
  incomplete = false,
): DisplaySegment {
  if (name === 'thought') {
    return { kind: 'thought', body: body.trim() };
  }
  if (name === 'done') {
    return { kind: 'done' };
  }
  if (name === 'context_tag') {
    return { kind: 'context_tag', body: body.trim() };
  }
  if (name === 'use_mcp_tool') {
    const server = innerTagText(body, 'server_name');
    const tool = innerTagText(body, 'tool_name');
    const label = [server, tool].filter(Boolean).join('/');
    return {
      kind: 'action',
      name,
      path: label || undefined,
      attrs: attrs.trim(),
      body: body.replace(/^\r?\n/, '').replace(/\r?\n$/, ''),
      selfClosing,
      ...(incomplete ? { incomplete: true } : {}),
    };
  }
  if (name === 'switch_mode') {
    const mode = attrValue(attrs, 'mode') ?? '';
    const label =
      mode === 'code'
        ? tr('chat.mode.short.code')
        : mode === 'terminal'
          ? tr('chat.mode.short.terminal')
          : mode === 'browser'
            ? tr('chat.mode.short.browser')
            : mode;
    return {
      kind: 'action',
      name,
      path: label || undefined,
      attrs: attrs.trim(),
      body: '',
      selfClosing,
      ...(incomplete ? { incomplete: true } : {}),
    };
  }
  if (name.startsWith('browser_')) {
    const label =
      attrValue(attrs, 'url') ?? attrValue(attrs, 'id') ?? attrValue(attrs, 'key') ?? attrValue(attrs, 'dy');
    return {
      kind: 'action',
      name,
      path: label,
      attrs: attrs.trim(),
      body: body.replace(/^\r?\n/, '').replace(/\r?\n$/, ''),
      selfClosing,
      ...(incomplete ? { incomplete: true } : {}),
    };
  }
  if (name === 'search_code') {
    const { query } = searchQueryLabel(attrs, body);
    const filter = decodeXmlEntities(attrValue(attrs, 'path_filter') ?? '').trim();
    return {
      kind: 'action',
      name,
      path: filter || query || undefined,
      attrs: attrs.trim(),
      body: body.replace(/^\r?\n/, '').replace(/\r?\n$/, ''),
      selfClosing,
      ...(incomplete ? { incomplete: true } : {}),
    };
  }
  if (name === 'db') {
    const conn = attrValue(attrs, 'conn') ?? '';
    const query = (attrValue(attrs, 'query') ?? body).trim().replace(/\s+/g, ' ');
    const short = query.length > 80 ? `${query.slice(0, 77)}...` : query;
    const label = [conn, short].filter(Boolean).join(' ');
    return {
      kind: 'action',
      name,
      path: label || undefined,
      attrs: attrs.trim(),
      body: body.replace(/^\r?\n/, '').replace(/\r?\n$/, ''),
      selfClosing,
      ...(incomplete ? { incomplete: true } : {}),
    };
  }
  if (name === 'list_directory') {
    return {
      kind: 'action',
      name,
      path: directoryDisplayPath(attrs),
      attrs: attrs.trim(),
      body: body.replace(/^\r?\n/, '').replace(/\r?\n$/, ''),
      selfClosing,
      ...(incomplete ? { incomplete: true } : {}),
    };
  }
  const stageName =
    name === 'start_stage' || name === 'complete_stage' ? attrValue(attrs, 'name') : undefined;
  return {
    kind: 'action',
    name,
    path: pathFromAttrs(attrs) ?? stageName,
    attrs: attrs.trim(),
    body: body.replace(/^\r?\n/, '').replace(/\r?\n$/, ''),
    selfClosing,
    ...(incomplete ? { incomplete: true } : {}),
  };
}

/**
 * Parse assistant XML protocol reply into display segments (document order).
 * Handles self-closing tags and incomplete open tags (streaming).
 * On failure, logs and falls back to plain text so chat history never blocks the UI.
 */
export function parseDisplaySegments(raw: string): DisplaySegment[] {
  if (!raw) return [];

  try {
    return parseDisplaySegmentsUnsafe(rewriteDsmlCalls(raw));
  } catch (e) {
    console.error('Failed to parse chat message for display:', e);
    return [{ kind: 'text', body: raw }];
  }
}

function parseDisplaySegmentsUnsafe(raw: string): DisplaySegment[] {
  const segments: DisplaySegment[] = [];
  let cursor = 0;
  CLOSED_RE.lastIndex = 0;

  let m: RegExpExecArray | null;
  while ((m = CLOSED_RE.exec(raw)) !== null) {
    pushGapWithCommands(segments, raw.slice(cursor, m.index), false);
    const name = m[1].toLowerCase();
    const attrs = m[2] ?? '';
    const body = m[3] ?? '';
    const selfClosing = /\/\s*>$/.test(m[0]);
    segments.push(toSegment(name, attrs, body, selfClosing));
    cursor = m.index + m[0].length;
  }

  pushGapWithCommands(segments, raw.slice(cursor), true);
  return segments;
}

/** Action segment for one `<run_command>`: shown as a block, never as chat text. */
function commandSegment(command: string): DisplaySegment {
  const first = command.split('\n')[0] ?? command;
  return {
    kind: 'action',
    name: 'run_command',
    path: first.length < command.length ? `${first}…` : first,
    attrs: '',
    body: command,
    selfClosing: false,
  };
}

/** Start of a streaming, not yet complete `<run_command` prefix at the end of `text`, or -1. */
function partialRunCommandStart(text: string): number {
  const lt = text.lastIndexOf('<');
  if (lt < 0 || text.indexOf('>', lt) >= 0) return -1;
  const typed = text.slice(lt + 1).toLowerCase();
  if (typed.length === 0 || typed.includes('\n') || typed.includes(' ')) return -1;
  return RUN_COMMAND_NAME.slice(1).startsWith(typed) ? lt : -1;
}

/**
 * Gap text between closed protocol tags. `<run_command>` is pulled out first, so the
 * command never ends up in a text segment. Broken or still-streaming tags are hidden up
 * to the end of their line instead of being shown as raw protocol.
 */
function pushGapWithCommands(segments: DisplaySegment[], text: string, atEnd: boolean) {
  if (!text) return;
  const re = /<run_command\b/gi;
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    pushGap(segments, text.slice(cursor, m.index), false);
    const scan = scanRunCommand(text, m.index);
    if (scan.ok) {
      segments.push(commandSegment(scan.command));
      cursor = scan.end;
    } else {
      const slice = text.slice(m.index);
      const firstLine = slice.split('\n')[0] ?? slice;
      const hasAttr = /^<run_command\b[^>]*\bcommand\s*=/i.test(firstLine);
      if (!hasAttr) {
        const closeMatch = /<\/run_command\s*>/i.exec(slice);
        cursor = closeMatch
          ? m.index + closeMatch.index + closeMatch[0].length
          : text.length;
      } else {
        const lineEnd = text.indexOf('\n', m.index);
        cursor = lineEnd < 0 ? text.length : lineEnd;
      }
    }
    re.lastIndex = cursor;
  }
  let rest = text.slice(cursor);
  if (atEnd) {
    const partial = partialRunCommandStart(rest);
    if (partial >= 0) rest = rest.slice(0, partial);
  }
  pushGap(segments, rest, atEnd);
}

/** Normalized XML shown inside a collapsed action block. */
export function formatActionXml(seg: Extract<DisplaySegment, { kind: 'action' }>): string {
  const attrs = seg.attrs ? ` ${seg.attrs}` : '';
  // Do not invent a closing tag — incomplete tags were not executed.
  if (seg.incomplete) {
    const body = seg.body ? `\n${seg.body}` : '';
    return `<${seg.name}${attrs}>${body}\n… [incomplete — missing </${seg.name}>]`;
  }
  if (seg.selfClosing || !seg.body) {
    return `<${seg.name}${attrs}></${seg.name}>`;
  }
  return `<${seg.name}${attrs}>\n${seg.body}\n</${seg.name}>`;
}

/** First JSON value in `text`, respecting strings. Empty when the text does not start with `{`. */
function takeJsonValue(text: string): string {
  if (!text.startsWith('{')) return '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(0, i + 1);
    }
  }
  return '';
}

/**
 * Model text buried in a provider body or an SDK validation error
 * (`Type validation failed: Value: {...}`). The chat stores that dump as the
 * error; the visible reply is `choices[0].delta.content`.
 */
export function unwrapModelPayload(raw: string): string | null {
  const marker = raw.indexOf('Value: ');
  const slice = (marker >= 0 ? raw.slice(marker + 'Value: '.length) : raw).trimStart();
  if (!slice.startsWith('{')) return null;
  if (marker < 0 && !slice.includes('"choices"')) return null;
  const jsonText = takeJsonValue(slice);
  if (!jsonText) return null;
  try {
    const parsed = JSON.parse(jsonText) as {
      choices?: { delta?: { content?: unknown }; message?: { content?: unknown } }[];
    };
    const choice = parsed.choices?.[0];
    const content = choice?.delta?.content ?? choice?.message?.content;
    return typeof content === 'string' && content.trim() ? content : null;
  } catch {
    return null;
  }
}

/** Prose the right-hand chat would show: payload unwrapped, thoughts and done tags removed. */
export function visibleModelReply(raw: string): string {
  const source = unwrapModelPayload(raw) ?? raw;
  const segments = segmentsForFinalReply(parseDisplaySegments(source));
  return segments
    .flatMap((segment) => (segment.kind === 'text' && segment.body.trim() ? [segment.body.trim()] : []))
    .join('\n\n');
}

export function actionSummaryLabel(
  name: string,
  path: string | undefined,
  labelFn: (name?: string) => string,
  incomplete?: boolean,
): string {
  const label = labelFn(name);
  const base = path != null && path !== '' ? `${label} · ${path}` : label;
  return incomplete ? tr('chat.activity.incomplete', { label: base }) : base;
}

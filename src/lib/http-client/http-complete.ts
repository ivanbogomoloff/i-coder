import {
  insertCompletionText,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  hoverTooltip,
  ViewPlugin,
  type DecorationSet,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view';
import { openFileTab } from '../fs/editor';
import { revealEditorLine } from '../editor/reveal';
import { findEnvKeyDefinition } from './env';
import {
  DYNAMIC_VAR_NAMES,
  dynamicVarDescription,
  resolveVarName,
  substituteText,
  type VarLookup,
} from './substitute';
import { parseHttpFile, requestAtLine } from './parse';
import type { HttpRequestBlock } from './types';
import { fileVarDefinition, placeholderAt } from './var-goto';

const METHOD_RE =
  /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)\s+(\S+)(?:\s+HTTP\/[\d.]+)?\s*$/i;
const HEADER_RE = /^([A-Za-z0-9!#$%&'*+.^_`|~-]+)\s*:\s*(.*)$/;
const FILE_VAR_RE = /^@([A-Za-z_][\w.]*)\s*=\s*(.*)$/;
const COMMENT_RE = /^\s*(#|\/\/)/;
const SCRIPT_OPEN_RE = /^(\s*)([<>])\s*\{%/;
const METHOD_TOKEN_RE = /^(\s*)([A-Za-z]*)(.*)$/;
const HEADER_TOKEN_RE = /^(\s*)([!#$%&'*+.^_`|~0-9A-Za-z-]*)(.*)$/;

export const HTTP_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'TRACE',
  'CONNECT',
] as const;

/** Standard request headers. No product-specific names. */
export const HTTP_HEADER_NAMES = [
  'Accept',
  'Accept-Charset',
  'Accept-Encoding',
  'Accept-Language',
  'Authorization',
  'Cache-Control',
  'Connection',
  'Content-Encoding',
  'Content-Language',
  'Content-Length',
  'Content-Type',
  'Cookie',
  'Date',
  'Expect',
  'Forwarded',
  'From',
  'Host',
  'If-Match',
  'If-Modified-Since',
  'If-None-Match',
  'If-Range',
  'If-Unmodified-Since',
  'Max-Forwards',
  'Origin',
  'Pragma',
  'Proxy-Authorization',
  'Range',
  'Referer',
  'TE',
  'Trailer',
  'Transfer-Encoding',
  'Upgrade',
  'User-Agent',
  'Via',
  'Warning',
] as const;

const HEADER_BOOST: Record<string, number> = {
  'Content-Type': 3,
  Authorization: 3,
  Accept: 2,
  Cookie: 2,
};

export type HttpCompleteCatalog = {
  env: Record<string, string>;
  runtimeVars: Record<string, string>;
};

export type CompletionTarget = {
  kind: 'method' | 'header' | 'var' | 'script';
  from: number;
  to: number;
  prefix: string;
  /** Set when `kind` is `script`. `< {%` is pre-request, `> {%` is post-response. */
  script?: 'pre' | 'post';
  /** Dot path before `prefix` (`client`, `client.global`). Empty at the top level of a script. */
  base?: string;
};

type Zone = 'preamble' | 'headers' | 'body';

/** `@name = value` assignments at or above the cursor. */
export function fileVarsVisibleAt(doc: string, lineIndex: number, col: number): Record<string, string> {
  const lines = doc.split('\n');
  const vars: Record<string, string> = {};
  const last = Math.min(Math.max(lineIndex, 0), lines.length - 1);
  for (let i = 0; i <= last; i++) {
    const line = lines[i] ?? '';
    const vm = FILE_VAR_RE.exec(line.trim());
    if (!vm) continue;
    if (i === last) {
      const at = line.indexOf('@');
      if (at < 0 || col <= at) continue;
    }
    vars[vm[1]] = vm[2].trim();
  }
  return vars;
}

function zoneBeforeLine(lines: string[], lineIndex: number): Zone {
  let zone: Zone = 'preamble';
  let inScript = false;
  for (let i = 0; i < lineIndex && i < lines.length; i++) {
    const line = lines[i];
    if (inScript) {
      if (line.trimStart().startsWith('###')) {
        inScript = false;
        zone = 'preamble';
        continue;
      }
      if (line.includes('%}')) inScript = false;
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.startsWith('###')) {
      zone = 'preamble';
      inScript = false;
      continue;
    }
    if (/^[<>]\s*\{%/.test(trimmed)) {
      if (trimmed.startsWith('>')) zone = 'body';
      inScript = !line.includes('%}');
      continue;
    }
    if (zone === 'body') continue;
    if (!trimmed || COMMENT_RE.test(line)) {
      if (zone === 'headers' && !trimmed) zone = 'body';
      continue;
    }
    if (zone === 'preamble') {
      if (FILE_VAR_RE.test(trimmed)) continue;
      if (METHOD_RE.test(trimmed)) zone = 'headers';
      continue;
    }
    if (HEADER_RE.test(line)) continue;
    zone = 'body';
  }
  return zone;
}

function varTarget(line: string, lineStart: number, col: number): CompletionTarget | null {
  const before = line.slice(0, col);
  const open = before.lastIndexOf('{{');
  if (open < 0) return null;
  const raw = before.slice(open + 2);
  if (raw.includes('}}')) return null;
  const ws = /^\s*/.exec(raw)?.[0].length ?? 0;
  const prefix = raw.slice(ws);
  if (/[{}]/.test(prefix)) return null;
  return { kind: 'var', from: lineStart + open + 2 + ws, to: lineStart + col, prefix };
}

type ScriptKind = 'pre' | 'post';

function scriptKindOf(mark: string): ScriptKind {
  return mark === '<' ? 'pre' : 'post';
}

/** Script source that contains `pos`, or null when the cursor is outside `{% %}`. */
function scriptContext(
  doc: string,
  pos: number,
): { kind: ScriptKind; codeFrom: number; codeTo: number } | null {
  const lines = doc.split('\n');
  const at = Math.max(0, Math.min(pos, doc.length));
  let offset = 0;
  let open: { kind: ScriptKind; codeFrom: number } | null = null;
  for (const line of lines) {
    const lineFrom = offset;
    const lineTo = offset + line.length;
    const onLine = at >= lineFrom && at <= lineTo;
    const col = at - lineFrom;
    if (open) {
      if (line.trimStart().startsWith('###')) {
        open = null;
      } else {
        const end = line.indexOf('%}');
        if (onLine) {
          if (end < 0 || col <= end + 1) {
            const codeTo = end >= 0 && col > end ? lineFrom + end : at;
            return { kind: open.kind, codeFrom: open.codeFrom, codeTo };
          }
          open = null;
        } else if (end >= 0) {
          open = null;
        }
      }
    }
    if (!open) {
      const opener = SCRIPT_OPEN_RE.exec(line);
      if (opener) {
        const openerEnd = opener[0].length;
        const kind = scriptKindOf(opener[2]);
        const end = line.indexOf('%}', openerEnd);
        const codeFrom = lineFrom + openerEnd;
        if (onLine && col >= openerEnd && (end < 0 || col <= end + 1)) {
          const codeTo = end >= 0 && col > end ? lineFrom + end : at;
          return { kind, codeFrom, codeTo };
        }
        if (end < 0) open = { kind, codeFrom };
      }
    }
    offset = lineTo + 1;
    if (lineFrom > at) break;
  }
  return null;
}

/**
 * Blank strings and comments so the identifier chain at the cursor can be read.
 * Null when the cursor is still inside a string or a comment.
 */
function blankScriptCode(source: string): string | null {
  let quote: '"' | "'" | '`' | null = null;
  let block = false;
  let lineComment = false;
  const out: string[] = [];
  for (let i = 0; i < source.length; i++) {
    const c = source[i] ?? '';
    const n = source[i + 1];
    if (lineComment) {
      if (c === '\n') {
        lineComment = false;
        out.push('\n');
      } else out.push(' ');
      continue;
    }
    if (block) {
      if (c === '*' && n === '/') {
        out.push(' ', ' ');
        block = false;
        i++;
      } else out.push(' ');
      continue;
    }
    if (quote) {
      if (c === '\\' && n != null) {
        out.push(' ', ' ');
        i++;
        continue;
      }
      if (c === quote) quote = null;
      out.push(' ');
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      out.push(' ');
      continue;
    }
    if (c === '/' && n === '/') {
      lineComment = true;
      out.push(' ', ' ');
      i++;
      continue;
    }
    if (c === '/' && n === '*') {
      block = true;
      out.push(' ', ' ');
      i++;
      continue;
    }
    out.push(c);
  }
  if (quote || block || lineComment) return null;
  return out.join('');
}

const SCRIPT_TAIL_RE = /(?:^|[^A-Za-z0-9_$.])((?:[A-Za-z_$][\w$]*\.)*)([A-Za-z_$][\w$]*)?$/;

/** Inside `{% %}`: a script completion, or null when the cursor is in a string, comment, or not on a name. */
function scriptAtCursor(
  doc: string,
  pos: number,
): { inside: true; target: CompletionTarget | null } | { inside: false } {
  const ctx = scriptContext(doc, pos);
  if (!ctx) return { inside: false };
  const blank = blankScriptCode(doc.slice(ctx.codeFrom, ctx.codeTo));
  if (blank == null) return { inside: true, target: null };
  const tail = SCRIPT_TAIL_RE.exec(blank);
  if (!tail) return { inside: true, target: null };
  const dotted = tail[1] ?? '';
  const prefix = tail[2] ?? '';
  const base = dotted.endsWith('.') ? dotted.slice(0, -1) : dotted;
  return {
    inside: true,
    target: {
      kind: 'script',
      script: ctx.kind,
      base,
      prefix,
      from: ctx.codeTo - prefix.length,
      to: ctx.codeTo,
    },
  };
}

/** Where completion should apply, or null when this spot is free text (body, URL, comments). */
export function completionTarget(doc: string, pos: number): CompletionTarget | null {
  const clamped = Math.max(0, Math.min(pos, doc.length));
  const lineStart = doc.lastIndexOf('\n', clamped - 1) + 1;
  const lineEndIdx = doc.indexOf('\n', clamped);
  const lineEnd = lineEndIdx < 0 ? doc.length : lineEndIdx;
  const line = doc.slice(lineStart, lineEnd);
  const col = clamped - lineStart;
  const asVar = varTarget(line, lineStart, col);
  if (asVar) return asVar;

  const lines = doc.split('\n');
  const lineIndex = doc.slice(0, lineStart).split('\n').length - 1;
  const asScript = scriptAtCursor(doc, clamped);
  if (asScript.inside) return asScript.target;
  const zone = zoneBeforeLine(lines, lineIndex);
  if (zone === 'body') return null;
  if (COMMENT_RE.test(line) || line.trimStart().startsWith('###') || line.trimStart().startsWith('@')) {
    return null;
  }

  if (zone === 'preamble') {
    const m = METHOD_TOKEN_RE.exec(line);
    if (!m) return null;
    const indent = m[1].length;
    const wordEnd = indent + m[2].length;
    if (col < indent || col > wordEnd) return null;
    return { kind: 'method', from: lineStart + indent, to: clamped, prefix: line.slice(indent, col) };
  }

  const h = HEADER_TOKEN_RE.exec(line);
  if (!h) return null;
  const indent = h[1].length;
  const nameEnd = indent + h[2].length;
  if (col < indent || col > nameEnd) return null;
  if (col === indent && h[2].length === 0 && h[3].length > 0) return null;
  return { kind: 'header', from: lineStart + indent, to: clamped, prefix: line.slice(indent, col) };
}

function preview(value: string): string {
  const one = value.replace(/\s+/g, ' ').trim();
  if (!one) return '(пусто)';
  if (one.length <= 48) return one;
  return `${one.slice(0, 45)}…`;
}

function sourceLabel(source: 'dynamic' | 'request' | 'file' | 'vars' | 'env'): string {
  if (source === 'file') return '@';
  return source;
}

/** Current value of a `{{name}}` placeholder, with nested `@host = {{baseUrl}}` expanded. */
export function describeVar(name: string, lookup: VarLookup): { value: string; source: string | null } {
  const dyn = dynamicVarDescription(name);
  if (dyn) return { value: dyn, source: 'dynamic' };
  const hit = resolveVarName(name, lookup);
  if (!hit.ok) return { value: 'не задано', source: null };
  const unresolved: string[] = [];
  return { value: substituteText(hit.value, lookup, unresolved), source: sourceLabel(hit.source) };
}

export function variableCompletions(lookup: VarLookup): Completion[] {
  const byName = new Map<string, Completion>();
  const put = (label: string, detail: string, info: string, boost: number) => {
    byName.set(label, { label, detail, info, boost, type: 'variable' });
  };
  for (const [name, value] of Object.entries(lookup.env)) {
    if (name === 'proxy') continue;
    put(name, 'env', preview(value), 0);
  }
  for (const [name, value] of Object.entries(lookup.runtimeVars)) {
    put(name, 'vars', preview(value), 1);
  }
  for (const [name, value] of Object.entries(lookup.fileVars)) {
    put(name, '@', preview(value), 2);
  }
  for (const name of DYNAMIC_VAR_NAMES) {
    put(name, 'dynamic', dynamicVarDescription(name) ?? '', 3);
  }
  return [...byName.values()];
}

function applyLabel(kind: 'method' | 'header' | 'var', label: string) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    const line = view.state.doc.lineAt(from);
    const rest = view.state.sliceDoc(to, line.to);
    const extra =
      kind === 'method'
        ? (/^[A-Za-z]*/.exec(rest)?.[0].length ?? 0)
        : kind === 'header'
          ? (/^[!#$%&'*+.^_`|~0-9A-Za-z-]*/.exec(rest)?.[0].length ?? 0)
          : (/^[^}\s]*/.exec(rest)?.[0].length ?? 0);
    const end = to + extra;
    const after = view.state.sliceDoc(end, line.to);
    let insert = label;
    if (kind === 'method' && !/^[ \t]/.test(after)) insert = `${label} `;
    else if (kind === 'header' && !/^\s*:/.test(after)) insert = `${label}: `;
    view.dispatch(insertCompletionText(view.state, insert, from, end));
  };
}

function applyScriptMember(label: string, asCall: boolean) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    const line = view.state.doc.lineAt(from);
    const rest = view.state.sliceDoc(to, line.to);
    const extra = /^[\w$]*/.exec(rest)?.[0].length ?? 0;
    const end = to + extra;
    const after = view.state.sliceDoc(end, line.to);
    const insert = asCall && !/^\s*\(/.test(after) ? `${label}(` : label;
    view.dispatch(insertCompletionText(view.state, insert, from, end));
  };
}

type ScriptMember = {
  label: string;
  type: 'function' | 'property' | 'variable';
  info: string;
  detail?: string;
};

const SCRIPT_CLIENT: ScriptMember[] = [
  { label: 'global', type: 'property', info: 'Переменные файла между запросами' },
  {
    label: 'test',
    type: 'function',
    detail: '(name, fn)',
    info: 'client.test(name, fn) — проверка; ошибка не останавливает остальные тесты',
  },
  {
    label: 'assert',
    type: 'function',
    detail: '(condition, message?)',
    info: 'client.assert(condition, message) — только внутри client.test',
  },
  {
    label: 'log',
    type: 'function',
    detail: '(...args)',
    info: 'client.log(...args) — строки на вкладке Script',
  },
];

const SCRIPT_GLOBAL: ScriptMember[] = [
  { label: 'set', type: 'function', detail: '(name, value)', info: 'client.global.set(name, value)' },
  { label: 'get', type: 'function', detail: '(name)', info: 'client.global.get(name) → string | undefined' },
  {
    label: 'clear',
    type: 'function',
    detail: '(name?)',
    info: 'client.global.clear(name?) — без имени очищает все',
  },
];

const SCRIPT_REQUEST: ScriptMember[] = [
  { label: 'variables', type: 'property', info: 'Переменные только этого запроса' },
];

const SCRIPT_REQUEST_VARS: ScriptMember[] = [
  { label: 'set', type: 'function', detail: '(name, value)', info: 'request.variables.set(name, value)' },
  { label: 'get', type: 'function', detail: '(name)', info: 'request.variables.get(name)' },
];

const SCRIPT_RESPONSE: ScriptMember[] = [
  { label: 'status', type: 'property', info: 'HTTP-статус ответа' },
  { label: 'headers', type: 'property', info: 'Заголовки ответа' },
  { label: 'body', type: 'property', info: 'Тело: JSON или текст' },
  { label: 'bodyText', type: 'property', info: 'Тело ответа как текст' },
  { label: 'time', type: 'property', info: 'Время запроса, миллисекунды' },
];

/** Members of a script path, or null when that path is not part of this script. */
export function scriptMembers(kind: ScriptKind, base: string): ScriptMember[] | null {
  if (base === '') {
    const roots: ScriptMember[] = [{ label: 'client', type: 'variable', info: 'API скрипта' }];
    if (kind === 'pre') roots.push({ label: 'request', type: 'variable', info: 'Только этот запрос' });
    else roots.push({ label: 'response', type: 'variable', info: 'Ответ текущего запроса' });
    return roots;
  }
  if (base === 'client') return SCRIPT_CLIENT;
  if (base === 'client.global') return SCRIPT_GLOBAL;
  if (kind === 'pre' && base === 'request') return SCRIPT_REQUEST;
  if (kind === 'pre' && base === 'request.variables') return SCRIPT_REQUEST_VARS;
  if (kind === 'post' && base === 'response') return SCRIPT_RESPONSE;
  return null;
}

function scriptCompletions(kind: ScriptKind, base: string): Completion[] {
  const members = scriptMembers(kind, base);
  if (!members) return [];
  return members.map((member) => ({
    label: member.label,
    type: member.type,
    detail: member.detail,
    info: member.info,
    apply: applyScriptMember(member.label, member.type === 'function'),
  }));
}

function optionsFor(target: CompletionTarget, lookup: VarLookup): Completion[] {
  if (target.kind === 'method') {
    return HTTP_METHODS.map((label) => ({
      label,
      type: 'keyword',
      apply: applyLabel('method', label),
    }));
  }
  if (target.kind === 'header') {
    return HTTP_HEADER_NAMES.map((label) => ({
      label,
      type: 'property',
      boost: HEADER_BOOST[label] ?? 0,
      apply: applyLabel('header', label),
    }));
  }
  if (target.kind === 'script') {
    return scriptCompletions(target.script ?? 'post', target.base ?? '');
  }
  return variableCompletions(lookup).map((option) => ({
    ...option,
    apply: applyLabel('var', option.label),
  }));
}

function validFor(kind: CompletionTarget['kind']): RegExp {
  if (kind === 'method') return /^[A-Za-z]*$/;
  if (kind === 'header') return /^[!#$%&'*+.^_`|~0-9A-Za-z-]*$/;
  if (kind === 'script') return /^[\w$]*$/;
  return /^[^}\n]*$/;
}

export type CatalogGetter = () => HttpCompleteCatalog;

function lookupAt(doc: string, pos: number, catalog: HttpCompleteCatalog): VarLookup {
  const lineStart = doc.lastIndexOf('\n', Math.max(0, pos) - 1) + 1;
  const lineIndex = doc.slice(0, lineStart).split('\n').length - 1;
  const col = pos - lineStart;
  return {
    env: catalog.env,
    runtimeVars: catalog.runtimeVars,
    fileVars: fileVarsVisibleAt(doc, lineIndex, col),
  };
}

export function httpCompletionSource(getCatalog: CatalogGetter): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    const doc = context.state.doc.toString();
    const target = completionTarget(doc, context.pos);
    if (!target) return null;
    const bare =
      target.kind === 'script'
        ? target.prefix.length === 0 && !target.base
        : target.kind !== 'var' && target.prefix.length === 0;
    if (bare && !context.explicit) return null;
    const options = optionsFor(target, lookupAt(doc, context.pos, getCatalog()));
    if (!options.length) return null;
    return { from: target.from, to: target.to, options, validFor: validFor(target.kind) };
  };
}

function hoverAt(view: EditorView, pos: number, side: -1 | 1, getCatalog: CatalogGetter): Tooltip | null {
  const line = view.state.doc.lineAt(Math.max(0, Math.min(pos, view.state.doc.length)));
  const at = side < 0 ? pos - 1 : pos;
  if (at < line.from || at >= line.to) return null;
  const re = /\{\{\s*([^{}]+?)\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line.text))) {
    const from = line.from + match.index;
    const to = from + match[0].length;
    if (at < from || at >= to) continue;
    const name = match[1].trim();
    const described = describeVar(name, lookupAt(view.state.doc.toString(), from + 2, getCatalog()));
    return {
      pos: from,
      end: to,
      above: true,
      create() {
        const dom = document.createElement('div');
        dom.className = 'cm-http-var-hover';
        const nameEl = document.createElement('div');
        nameEl.className = 'cm-http-var-hover-name';
        nameEl.textContent = name;
        const valueEl = document.createElement('div');
        valueEl.className = 'cm-http-var-hover-value';
        valueEl.textContent = described.value;
        dom.append(nameEl, valueEl);
        if (described.source) {
          const src = document.createElement('div');
          src.className = 'cm-http-var-hover-src';
          src.textContent = described.source;
          dom.append(src);
        }
        return { dom };
      },
    };
  }
  return null;
}

const httpCompleteTheme = EditorView.theme({
  '.cm-tooltip .cm-http-var-hover': {
    padding: '0.35rem 0.5rem',
    maxWidth: '24rem',
    fontSize: '0.75rem',
  },
  '.cm-http-var-hover-name': {
    fontWeight: '600',
  },
  '.cm-http-var-hover-value': {
    marginTop: '0.2rem',
    whiteSpace: 'pre-wrap',
    overflow: 'auto',
    maxHeight: '8rem',
    wordBreak: 'break-all',
  },
  '.cm-http-var-hover-src': {
    marginTop: '0.2rem',
    opacity: '0.7',
  },
});

const SCRIPT_SET_RE = /(client\.global|request\.variables)\.set\(\s*["']([^"']+)["']/g;

function collectScriptSets(
  source: string | null,
  kind: 'client.global' | 'request.variables',
  into: Set<string>,
) {
  if (!source) return;
  SCRIPT_SET_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCRIPT_SET_RE.exec(source))) {
    if (match[1] === kind) into.add(match[2]);
  }
}

function blockOwningPlaceholder(blocks: HttpRequestBlock[], line: number): HttpRequestBlock | null {
  const direct = requestAtLine(blocks, line);
  if (direct && line >= direct.startLine && line < direct.endLine) return direct;
  let next: HttpRequestBlock | null = null;
  for (const block of blocks) {
    if (block.startLine > line && (!next || block.startLine < next.startLine)) next = block;
  }
  return next ?? direct;
}

/** `request.variables` of this request, and `client.global` set in this pre-script or earlier requests. */
function scriptDefinesName(blocks: HttpRequestBlock[], block: HttpRequestBlock, name: string): boolean {
  const names = new Set<string>();
  collectScriptSets(block.preScript, 'request.variables', names);
  collectScriptSets(block.preScript, 'client.global', names);
  if (names.has(name)) return true;
  for (const prev of blocks) {
    if (prev.startLine >= block.startLine) continue;
    collectScriptSets(prev.preScript, 'client.global', names);
    collectScriptSets(prev.postScript, 'client.global', names);
    if (names.has(name)) return true;
  }
  return false;
}

/** `{{name}}` ranges whose value is not in env, `@`, `client.global`, a script, or a dynamic placeholder. */
export function missingPlaceholderRanges(
  doc: string,
  catalog: HttpCompleteCatalog,
): { from: number; to: number }[] {
  const blocks = parseHttpFile(doc);
  const out: { from: number; to: number }[] = [];
  const re = /\{\{\s*([^{}]+?)\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(doc))) {
    const name = match[1].trim();
    const from = match.index;
    const to = from + match[0].length;
    if (dynamicVarDescription(name)) continue;
    const lineStart = doc.lastIndexOf('\n', Math.max(0, from) - 1) + 1;
    const lineIndex = doc.slice(0, lineStart).split('\n').length - 1;
    const lookup: VarLookup = {
      env: catalog.env,
      runtimeVars: catalog.runtimeVars,
      fileVars: fileVarsVisibleAt(doc, lineIndex, from - lineStart),
    };
    if (resolveVarName(name, lookup).ok) continue;
    const block = blockOwningPlaceholder(blocks, lineIndex);
    if (block && scriptDefinesName(blocks, block, name)) continue;
    out.push({ from, to });
  }
  return out;
}

const missingVarMark = Decoration.mark({ class: 'cm-http-var-missing' });

function missingVarDecorations(doc: string, catalog: HttpCompleteCatalog): DecorationSet {
  return Decoration.set(missingPlaceholderRanges(doc, catalog).map((range) => missingVarMark.range(range.from, range.to)));
}

/** Paint `{{name}}` when the variable is not defined anywhere visible to the editor. */
export function httpMissingVarExtensions(getCatalog: CatalogGetter): Extension {
  return [
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        constructor(view: EditorView) {
          this.decorations = missingVarDecorations(view.state.doc.toString(), getCatalog());
        }
        update(update: ViewUpdate) {
          this.decorations = missingVarDecorations(update.state.doc.toString(), getCatalog());
        }
      },
      { decorations: (plugin) => plugin.decorations },
    ),
    EditorView.theme({
      '.cm-http-var-missing, .cm-http-var-missing *': {
        color: '#e5534b',
      },
    }),
  ];
}

/** Hover for `{{var}}`. Completions are registered separately so AI autocomplete can own the list. */
export function httpCompletionExtensions(getCatalog: CatalogGetter): Extension {
  return [
    hoverTooltip((view, pos, side) => hoverAt(view, pos, side, getCatalog)),
    httpCompleteTheme,
  ];
}

export type HttpVarJumpContext = {
  httpPath: string;
  envName: string | null;
  toast: (message: string) => void;
};

function modifierClick(event: MouseEvent): boolean {
  return event.button === 0 && (event.metaKey || event.ctrlKey);
}

async function jumpToHttpVar(view: EditorView, from: number, name: string, ctx: HttpVarJumpContext) {
  const fileDef = fileVarDefinition(view.state.doc.toString(), from, name);
  if (fileDef) {
    view.dispatch({
      selection: { anchor: fileDef.from, head: fileDef.to },
      effects: EditorView.scrollIntoView(fileDef.from, { y: 'center' }),
    });
    view.focus();
    return;
  }
  if (dynamicVarDescription(name) || !ctx.envName) {
    ctx.toast(missingVarMessage(name, ctx.envName));
    return;
  }
  const loc = await findEnvKeyDefinition(ctx.httpPath, ctx.envName, name);
  if (!loc) {
    ctx.toast(missingVarMessage(name, ctx.envName));
    return;
  }
  revealEditorLine(loc.path, loc.line, loc.line, loc.column, loc.endColumn);
  await openFileTab(loc.path);
}

function missingVarMessage(name: string, envName: string | null): string {
  if (dynamicVarDescription(name) || envName) return `Нет определения ${name}`;
  return 'Выберите окружение';
}

function setGotoCursor(view: EditorView, event: MouseEvent) {
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  const hit =
    (event.metaKey || event.ctrlKey) && pos != null && placeholderAt(view.state.doc.toString(), pos);
  view.dom.classList.toggle('cm-http-var-goto', !!hit);
}

/** Cmd/Ctrl+click on `{{name}}` jumps to `@name` or the selected environment key. */
export function httpVarJumpExtensions(getCtx: () => HttpVarJumpContext): Extension {
  return [
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (!modifierClick(event)) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos == null) return false;
        const hit = placeholderAt(view.state.doc.toString(), pos);
        if (!hit) return false;
        event.preventDefault();
        void jumpToHttpVar(view, hit.from, hit.name, getCtx());
        return true;
      },
      mousemove(event, view) {
        setGotoCursor(view, event);
        return false;
      },
      mouseleave(_event, view) {
        view.dom.classList.remove('cm-http-var-goto');
        return false;
      },
    }),
    ViewPlugin.fromClass(
      class {
        view: EditorView;
        onKey: (event: Event) => void;
        constructor(view: EditorView) {
          this.view = view;
          this.onKey = (event: Event) => {
            if (event instanceof KeyboardEvent && (event.metaKey || event.ctrlKey)) return;
            this.view.dom.classList.remove('cm-http-var-goto');
          };
          window.addEventListener('keyup', this.onKey);
          window.addEventListener('blur', this.onKey);
        }
        destroy() {
          window.removeEventListener('keyup', this.onKey);
          window.removeEventListener('blur', this.onKey);
          this.view.dom.classList.remove('cm-http-var-goto');
        }
      },
    ),
    EditorView.theme({
      '&.cm-http-var-goto, &.cm-http-var-goto .cm-content': {
        cursor: 'pointer',
      },
    }),
  ];
}

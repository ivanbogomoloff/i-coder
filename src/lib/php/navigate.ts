import type { FrameworkFlags } from './detect';

const SERVICES = new Set([
  'config/services.yaml',
  'config/services.yml',
  'config/services.xml',
  'config/services.php',
]);

const FQCN = /^[A-Za-z_][A-Za-z0-9_]*(\\[A-Za-z_][A-Za-z0-9_]*)+$/;
const CLASS_CHAR = /[A-Za-z0-9_\\]/;

export type FrameworkHit =
  | { kind: 'symfony-template'; name: string }
  | { kind: 'laravel-view'; name: string }
  | { kind: 'laravel-auth'; method: string }
  | { kind: 'laravel-config'; key: string }
  | { kind: 'class'; fqcn: string };

/** A config file that might define this dotted key, longest prefix first. */
export type LaravelConfigFile = { path: string; segments: string[] };

const CONFIG_READ = new Set(['get', 'string', 'integer', 'boolean', 'float', 'array']);
const CONFIG_NOT_FOUND = /^Config \[(.*)\] not found\.$/;

/** Methods of Guard, StatefulGuard and Factory. `auth()` is typed as a union, so Intelephense misses these. */
const LARAVEL_AUTH_METHODS = new Set([
  'check',
  'guest',
  'user',
  'id',
  'validate',
  'hasUser',
  'setUser',
  'attempt',
  'once',
  'login',
  'loginUsingId',
  'onceUsingId',
  'viaRemember',
  'logout',
  'guard',
  'shouldUse',
]);

export function laravelAuthMethodKnown(name: string): boolean {
  return LARAVEL_AUTH_METHODS.has(name);
}

export function isServicesPath(path: string): boolean {
  return SERVICES.has(path.replace(/\\/g, '/'));
}

export function isTwigPath(path: string): boolean {
  return path.toLowerCase().endsWith('.twig');
}

export function isBladePath(path: string): boolean {
  return path.toLowerCase().endsWith('.blade.php');
}

export function isPhpPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (lower.endsWith('.blade.php')) return false;
  return lower.endsWith('.php') || lower.endsWith('.phtml');
}

function fileCanJump(path: string, prefs: FrameworkFlags): boolean {
  if (prefs.symfony && (isPhpPath(path) || isTwigPath(path) || isServicesPath(path))) return true;
  if (prefs.laravel && (isPhpPath(path) || isBladePath(path))) return true;
  return false;
}

export function isFqcn(text: string): boolean {
  return FQCN.test(text.replace(/^\\+/, ''));
}

type StringSpan = { start: number; end: number; text: string };

/** A quoted string on this line that contains `col` (quotes themselves count). */
function stringAt(line: string, col: number): StringSpan | null {
  let i = 0;
  while (i < line.length) {
    const quote = line[i];
    if (quote !== '"' && quote !== "'") {
      i += 1;
      continue;
    }
    let j = i + 1;
    let text = '';
    while (j < line.length) {
      if (line[j] === '\\' && j + 1 < line.length) {
        const next = line[j + 1] ?? '';
        if (next === '\\' || next === quote) {
          text += next;
          j += 2;
          continue;
        }
        text += '\\';
        j += 1;
        continue;
      }
      if (line[j] === quote) break;
      text += line[j];
      j += 1;
    }
    if (j >= line.length) return null;
    if (col >= i && col <= j) return { start: i + 1, end: j, text };
    i = j + 1;
  }
  return null;
}

type ClassSpan = { start: number; end: number; text: string };

function classAt(line: string, col: number): ClassSpan | null {
  let c = col;
  if (c > line.length) return null;
  if (c === line.length || !CLASS_CHAR.test(line[c] ?? '')) {
    if (c > 0 && CLASS_CHAR.test(line[c - 1] ?? '')) c -= 1;
    else return null;
  }
  let start = c;
  let end = c + 1;
  while (start > 0 && CLASS_CHAR.test(line[start - 1] ?? '')) start -= 1;
  while (end < line.length && CLASS_CHAR.test(line[end] ?? '')) end += 1;
  const raw = line.slice(start, end);
  const lead = raw.length - raw.replace(/^\\+/, '').length;
  const text = raw.slice(lead);
  if (!isFqcn(text)) return null;
  return { start: start + lead, end, text };
}

type CallBefore = { name: string; receiver: string };

/** Identifier of the call whose argument string starts at `quoteIndex`. */
function callBefore(doc: string, quoteIndex: number): CallBefore | null {
  let i = quoteIndex - 1;
  while (i >= 0 && /\s/.test(doc[i] ?? '')) i -= 1;
  if (doc[i] === '(') {
    i -= 1;
    while (i >= 0 && /\s/.test(doc[i] ?? '')) i -= 1;
  }
  const end = i + 1;
  while (i >= 0 && /[A-Za-z0-9_]/.test(doc[i] ?? '')) i -= 1;
  const name = doc.slice(i + 1, end);
  if (!name) return null;
  const nameStart = i + 1;
  let j = nameStart - 1;
  while (j >= 0 && /\s/.test(doc[j] ?? '')) j -= 1;
  let receiver = '';
  if (doc[j] === ':' && doc[j - 1] === ':') {
    j -= 2;
    while (j >= 0 && /\s/.test(doc[j] ?? '')) j -= 1;
    const rend = j + 1;
    while (j >= 0 && /[A-Za-z0-9_\\]/.test(doc[j] ?? '')) j -= 1;
    receiver = doc.slice(j + 1, rend);
  }
  return { name, receiver };
}

const BLADE_DIRECTIVE =
  /@(includeIf|includeWhen|includeUnless|include|extends|component)\b([^@]*)$/;

/** True when this opening quote is the first string of a Blade include/extends/component. */
function bladeViewString(doc: string, quoteIndex: number): boolean {
  const slice = doc.slice(Math.max(0, quoteIndex - 180), quoteIndex);
  const match = BLADE_DIRECTIVE.exec(slice);
  if (!match) return false;
  return !match[2].includes("'") && !match[2].includes('"');
}

function lineAt(doc: string, pos: number): { lineStart: number; col: number; line: string } {
  const clamped = Math.max(0, Math.min(pos, doc.length));
  const lineStart = doc.lastIndexOf('\n', clamped - 1) + 1;
  const lineEnd = doc.indexOf('\n', clamped);
  const end = lineEnd === -1 ? doc.length : lineEnd;
  return { lineStart, col: clamped - lineStart, line: doc.slice(lineStart, end) };
}

/**
 * Underline range while Ctrl/Cmd is held: a whole quoted string, or a class name that contains `\`.
 * Null when this file has no enabled framework jump.
 */
export function frameworkHoverRange(
  line: string,
  lineStart: number,
  col: number,
  path: string,
  prefs: FrameworkFlags,
): { from: number; to: number } | null {
  if (!fileCanJump(path, prefs)) return null;
  const str = stringAt(line, col);
  if (str && str.text.length) return { from: lineStart + str.start, to: lineStart + str.end };
  const cls = classAt(line, col);
  if (cls) return { from: lineStart + cls.start, to: lineStart + cls.end };
  return null;
}

/** What Ctrl+click should open at this offset, or null to keep the ordinary definition jump. */
export function frameworkHitAt(
  doc: string,
  pos: number,
  path: string,
  prefs: FrameworkFlags,
): FrameworkHit | null {
  if (!fileCanJump(path, prefs)) return null;
  const { lineStart, col, line } = lineAt(doc, pos);
  const str = stringAt(line, col);
  if (str) {
    const quoteIndex = lineStart + str.start - 1;
    if (prefs.symfony && (isPhpPath(path) || isTwigPath(path))) {
      const call = callBefore(doc, quoteIndex);
      if (isPhpPath(path) && call && (call.name === 'render' || call.name === 'renderView')) {
        return { kind: 'symfony-template', name: str.text };
      }
      if (isTwigPath(path) && call && (call.name === 'extends' || call.name === 'include' || call.name === 'embed')) {
        return { kind: 'symfony-template', name: str.text };
      }
    }
    if (prefs.laravel && isPhpPath(path)) {
      const call = callBefore(doc, quoteIndex);
      if (call && (call.name === 'view' || (call.name === 'make' && call.receiver === 'View'))) {
        return { kind: 'laravel-view', name: str.text };
      }
    }
    if (prefs.laravel && isBladePath(path) && bladeViewString(doc, quoteIndex)) {
      return { kind: 'laravel-view', name: str.text };
    }
    if (prefs.laravel && (isPhpPath(path) || isBladePath(path))) {
      const key = laravelConfigKey(doc, quoteIndex, str.text);
      if (key) return { kind: 'laravel-config', key };
    }
    if (prefs.symfony && isServicesPath(path) && isFqcn(str.text)) {
      return { kind: 'class', fqcn: str.text.replace(/^\\+/, '') };
    }
    return null;
  }
  if (prefs.laravel && (isPhpPath(path) || isBladePath(path))) {
    const method = authMethodAt(line, col);
    if (method) return { kind: 'laravel-auth', method };
  }
  if (prefs.symfony && isServicesPath(path)) {
    const cls = classAt(line, col);
    if (cls) return { kind: 'class', fqcn: cls.text };
  }
  return null;
}

/**
 * Method name under the cursor in `auth()->user()`.
 * Intelephense skips it: `auth()` is typed `AuthFactory|Guard`, and `user()` exists only on `Guard`.
 */
function authMethodAt(line: string, col: number): string | null {
  let c = col;
  if (c > line.length) return null;
  if (c === line.length || !/[A-Za-z0-9_]/.test(line[c] ?? '')) {
    if (c > 0 && /[A-Za-z0-9_]/.test(line[c - 1] ?? '')) c -= 1;
    else return null;
  }
  let start = c;
  let end = c + 1;
  while (start > 0 && /[A-Za-z0-9_]/.test(line[start - 1] ?? '')) start -= 1;
  while (end < line.length && /[A-Za-z0-9_]/.test(line[end] ?? '')) end += 1;
  const method = line.slice(start, end);
  let i = start - 1;
  while (i >= 0 && /\s/.test(line[i] ?? '')) i -= 1;
  if (line[i] !== '>' || line[i - 1] !== '-') return null;
  i -= 2;
  while (i >= 0 && /\s/.test(line[i] ?? '')) i -= 1;
  if (line[i] !== ')') return null;
  let depth = 1;
  i -= 1;
  while (i >= 0 && depth > 0) {
    const ch = line[i];
    if (ch === ')') depth += 1;
    else if (ch === '(') depth -= 1;
    i -= 1;
  }
  if (depth !== 0) return null;
  while (i >= 0 && /\s/.test(line[i] ?? '')) i -= 1;
  const nameEnd = i + 1;
  while (i >= 0 && /[A-Za-z0-9_]/.test(line[i] ?? '')) i -= 1;
  if (line.slice(i + 1, nameEnd) !== 'auth') return null;
  if (i >= 0 && /[A-Za-z0-9_]/.test(line[i] ?? '')) return null;
  let j = end;
  while (j < line.length && /\s/.test(line[j] ?? '')) j += 1;
  if (line[j] !== '(') return null;
  return method;
}

/**
 * Fully qualified class under the cursor: a `use` import, or the current namespace for a bare name.
 * Null for variables, method calls and names that are not types.
 */
export function phpImportedClassAt(doc: string, pos: number): string | null {
  const { line, col } = lineAt(doc, pos);
  if (stringAt(line, col)) return null;
  const word = identAt(line, col);
  if (!word || !/^[A-Z]/.test(word.name)) return null;
  if (word.start > 0 && line[word.start - 1] === '$') return null;
  let before = word.start - 1;
  while (before >= 0 && /\s/.test(line[before] ?? '')) before -= 1;
  if (line[before] === '>' && line[before - 1] === '-') return null;
  let after = word.end;
  while (after < line.length && /\s/.test(line[after] ?? '')) after += 1;
  if (line[after] === '(' && !/\b(?:new|catch|instanceof)\s*$/.test(line.slice(0, word.start))) return null;
  const imported = useAliases(doc).get(word.name);
  if (imported) return imported;
  const ns = namespaceName(doc);
  return ns ? `${ns}\\${word.name}` : null;
}

function identAt(line: string, col: number): { name: string; start: number; end: number } | null {
  let c = col;
  if (c > line.length) return null;
  if (c === line.length || !/[A-Za-z0-9_]/.test(line[c] ?? '')) {
    if (c > 0 && /[A-Za-z0-9_]/.test(line[c - 1] ?? '')) c -= 1;
    else return null;
  }
  let start = c;
  let end = c + 1;
  while (start > 0 && /[A-Za-z0-9_]/.test(line[start - 1] ?? '')) start -= 1;
  while (end < line.length && /[A-Za-z0-9_]/.test(line[end] ?? '')) end += 1;
  return { name: line.slice(start, end), start, end };
}

function namespaceName(doc: string): string | null {
  const match = /\bnamespace\s+\\?([A-Za-z_][A-Za-z0-9_]*(?:\\[A-Za-z_][A-Za-z0-9_]*)*)\s*[;{]/.exec(doc);
  return match?.[1] ?? null;
}

function useAliases(doc: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of doc.split('\n')) {
    const match = /^\s*use\s+(?!function\b)(?!const\b)(.+);/.exec(line);
    if (!match) continue;
    const body = match[1].trim();
    const group = /^\\?([A-Za-z_][A-Za-z0-9_]*(?:\\[A-Za-z_][A-Za-z0-9_]*)*)\\\{([^}]+)\}$/.exec(body);
    if (group) {
      for (const part of group[2].split(',')) bindUse(part, map, group[1]);
      continue;
    }
    bindUse(body, map, '');
  }
  return map;
}

function bindUse(clause: string, map: Map<string, string>, prefix: string): void {
  const trimmed = clause.trim().replace(/^\\/, '');
  if (!trimmed) return;
  const alias = /^(.*?)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(trimmed);
  const target = (alias ? alias[1] : trimmed).trim().replace(/^\\/, '');
  const name = alias ? alias[2] : (target.split('\\').pop() ?? '');
  if (!name || !target || target.includes('{')) return;
  map.set(name, prefix ? `${prefix}\\${target}` : target);
}

/** Symfony logical template name → project path under templates/. */
export function symfonyTemplatePaths(name: string): string[] {
  let n = name.trim().replace(/\\/g, '/');
  if (!n || n.includes('..')) return [];
  const bundle = /^@[^/]+\/(.*)$/.exec(n);
  if (bundle) n = bundle[1];
  n = n.replace(/^\/+/, '');
  if (!n) return [];
  if (n.endsWith('.twig')) return [`templates/${n}`];
  return [`templates/${n}.html.twig`];
}

/** Laravel view name (`users.index`) → project path under resources/views/. */
export function laravelViewPaths(name: string): string[] {
  let n = name.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!n || n.includes('..')) return [];
  if (n.endsWith('.blade.php')) return [`resources/views/${n}`];
  return [`resources/views/${n.replace(/\./g, '/')}.blade.php`];
}

/** Key inside `Config [key] not found.`, or null when the message is something else. */
export function configKeyFromDiagnostic(message: string): string | null {
  const key = CONFIG_NOT_FOUND.exec(message)?.[1] ?? '';
  return isDotKey(key) ? key : null;
}

/**
 * Files that can define `key`, longest path prefix first.
 * `database.connections.pgsql.driver` tries `config/database/connections/pgsql/driver.php`
 * before `config/database.php` with the remaining segments.
 */
export function laravelConfigCandidates(key: string): LaravelConfigFile[] {
  if (!isDotKey(key)) return [];
  const parts = key.split('.');
  const out: LaravelConfigFile[] = [];
  for (let n = parts.length; n >= 1; n--) {
    out.push({
      path: `config/${parts.slice(0, n).join('/')}.php`,
      segments: parts.slice(n),
    });
  }
  return out;
}

export type ConfigLocation = { path: string; line: number; column: number };

/** First candidate whose file contains the remaining segments. `read` returns null when the file is absent. */
export async function resolveLaravelConfig(
  key: string,
  read: (path: string) => Promise<string | null>,
): Promise<ConfigLocation | null> {
  for (const candidate of laravelConfigCandidates(key)) {
    let text: string | null;
    try {
      text = await read(candidate.path);
    } catch {
      continue;
    }
    if (text == null) continue;
    const at = phpConfigKeyAt(text, candidate.segments);
    if (!at) continue;
    return { path: candidate.path, line: at.line, column: at.column };
  }
  return null;
}

/**
 * 1-based line and 0-based column of the nested key inside a config file's returned array.
 * An empty segment list points at `return`. Null when the file has no such key.
 */
export function phpConfigKeyAt(
  content: string,
  segments: readonly string[],
): { line: number; column: number } | null {
  const ret = findReturnArray(content);
  if (!ret) return null;
  if (segments.length === 0) return positionAt(content, ret.returnAt);
  const at = findInArray(content, ret.bodyFrom, ret.bodyTo, segments);
  if (at == null) return null;
  return positionAt(content, at);
}

function isDotKey(key: string): boolean {
  if (!key || key.includes('..') || key.startsWith('.') || key.endsWith('.')) return false;
  return key.split('.').every((part) => part.length > 0 && !/[\\/]/.test(part));
}

type ConfigCall = { name: string; via: 'bare' | '::' | '->'; receiver: string };

/** First string argument of `config()`, `Config::get()` or `config()->get()`. */
function laravelConfigKey(doc: string, quoteIndex: number, text: string): string | null {
  const key = text.trim();
  if (!isDotKey(key)) return null;
  const call = configCallBefore(doc, quoteIndex);
  if (!call) return null;
  if (call.name === 'config' && call.via === 'bare') return key;
  if (!CONFIG_READ.has(call.name)) return null;
  if (call.via === '::' && call.receiver === 'Config') return key;
  if (call.via === '->' && call.receiver === 'config') return key;
  return null;
}

/** Call whose opening parenthesis is the first non-space before this quote. */
function configCallBefore(doc: string, quoteIndex: number): ConfigCall | null {
  let i = quoteIndex - 1;
  while (i >= 0 && /\s/.test(doc[i] ?? '')) i -= 1;
  if (doc[i] !== '(') return null;
  i -= 1;
  while (i >= 0 && /\s/.test(doc[i] ?? '')) i -= 1;
  const end = i + 1;
  while (i >= 0 && /[A-Za-z0-9_]/.test(doc[i] ?? '')) i -= 1;
  const name = doc.slice(i + 1, end);
  if (!name) return null;
  const nameStart = i + 1;
  let j = nameStart - 1;
  while (j >= 0 && /\s/.test(doc[j] ?? '')) j -= 1;
  if (doc[j] === ':' && doc[j - 1] === ':') {
    j -= 2;
    while (j >= 0 && /\s/.test(doc[j] ?? '')) j -= 1;
    const rend = j + 1;
    while (j >= 0 && /[A-Za-z0-9_\\]/.test(doc[j] ?? '')) j -= 1;
    const receiver = doc.slice(j + 1, rend).split('\\').pop() ?? '';
    return { name, via: '::', receiver };
  }
  if (doc[j] === '>' && doc[j - 1] === '-') {
    const receiver = callReceiverBeforeArrow(doc, j - 2);
    return receiver ? { name, via: '->', receiver } : null;
  }
  if (j >= 0 && (doc[j] === '$' || /[A-Za-z0-9_]/.test(doc[j] ?? ''))) return null;
  return { name, via: 'bare', receiver: '' };
}

/** Name of `name()` immediately before an arrow that ends at `j` (the char before `-`). */
function callReceiverBeforeArrow(doc: string, j: number): string | null {
  while (j >= 0 && /\s/.test(doc[j] ?? '')) j -= 1;
  if (doc[j] !== ')') return null;
  let depth = 1;
  j -= 1;
  while (j >= 0 && depth > 0) {
    const ch = doc[j];
    if (ch === ')') depth += 1;
    else if (ch === '(') depth -= 1;
    j -= 1;
  }
  if (depth !== 0) return null;
  while (j >= 0 && /\s/.test(doc[j] ?? '')) j -= 1;
  const end = j + 1;
  while (j >= 0 && /[A-Za-z0-9_]/.test(doc[j] ?? '')) j -= 1;
  const name = doc.slice(j + 1, end);
  if (!name || (j >= 0 && (doc[j] === '$' || /[A-Za-z0-9_]/.test(doc[j] ?? '')))) return null;
  return name;
}

function positionAt(content: string, offset: number): { line: number; column: number } {
  let line = 1;
  let column = 0;
  const stop = Math.max(0, Math.min(offset, content.length));
  for (let i = 0; i < stop; i++) {
    if (content[i] === '\n') {
      line += 1;
      column = 0;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

function isWordAt(content: string, i: number, word: string): boolean {
  if (!content.startsWith(word, i)) return false;
  const before = i > 0 ? (content[i - 1] ?? '') : '';
  const after = content[i + word.length] ?? '';
  return !/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after);
}

function skipTrivia(content: string, i: number, end: number): number {
  while (i < end) {
    const ch = content[i] ?? '';
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '#') {
      i += 1;
      while (i < end && content[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && content[i + 1] === '/') {
      i += 2;
      while (i < end && content[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && content[i + 1] === '*') {
      i += 2;
      while (i + 1 < end && !(content[i] === '*' && content[i + 1] === '/')) i += 1;
      i = Math.min(end, i + 2);
      continue;
    }
    break;
  }
  return i;
}

function readString(
  content: string,
  i: number,
  end: number,
): { text: string; contentFrom: number; to: number } | null {
  const quote = content[i];
  if (quote !== "'" && quote !== '"') return null;
  let j = i + 1;
  let text = '';
  while (j < end) {
    if (content[j] === '\\' && j + 1 < end) {
      const next = content[j + 1] ?? '';
      if (next === '\\' || next === quote) {
        text += next;
        j += 2;
        continue;
      }
      text += '\\';
      j += 1;
      continue;
    }
    if (content[j] === quote) return { text, contentFrom: i + 1, to: j + 1 };
    text += content[j] ?? '';
    j += 1;
  }
  return null;
}

/** Index of the closing bracket, or null. `openAt` points at the opener. */
function matchBracket(content: string, openAt: number, end: number, close: string): number | null {
  let depth = 0;
  let i = openAt;
  while (i < end) {
    i = skipTrivia(content, i, end);
    if (i >= end) return null;
    const ch = content[i] ?? '';
    if (ch === "'" || ch === '"') {
      const str = readString(content, i, end);
      if (!str) return null;
      i = str.to;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0 && ch === close) return i;
      if (depth < 0) return null;
    }
    i += 1;
  }
  return null;
}

function findReturnArray(content: string): { returnAt: number; bodyFrom: number; bodyTo: number } | null {
  const end = content.length;
  let i = 0;
  while (i < end) {
    i = skipTrivia(content, i, end);
    if (i >= end) return null;
    const ch = content[i] ?? '';
    if (ch === "'" || ch === '"') {
      const str = readString(content, i, end);
      if (!str) return null;
      i = str.to;
      continue;
    }
    if (isWordAt(content, i, 'return')) {
      const returnAt = i;
      const after = skipTrivia(content, i + 'return'.length, end);
      if (content[after] === '[') {
        const close = matchBracket(content, after, end, ']');
        if (close == null) return null;
        return { returnAt, bodyFrom: after + 1, bodyTo: close };
      }
      if (isWordAt(content, after, 'array')) {
        const paren = skipTrivia(content, after + 'array'.length, end);
        if (content[paren] === '(') {
          const close = matchBracket(content, paren, end, ')');
          if (close == null) return null;
          return { returnAt, bodyFrom: paren + 1, bodyTo: close };
        }
      }
      i = after;
      continue;
    }
    i += 1;
  }
  return null;
}

type ArrayElement = {
  key: { text: string; at: number } | null;
  valueAt: number;
  array: { from: number; to: number } | null;
  next: number;
};

function findInArray(content: string, from: number, to: number, segments: readonly string[]): number | null {
  const want = segments[0] ?? '';
  const rest = segments.slice(1);
  const numeric = /^\d+$/.test(want) ? Number(want) : null;
  let positional = 0;
  let i = from;
  while (i < to) {
    i = skipTrivia(content, i, to);
    if (i >= to) break;
    if (content[i] === ',') {
      i += 1;
      continue;
    }
    const element = readElement(content, i, to);
    if (!element || element.next <= i) break;
    const keyText = element.key?.text ?? null;
    if (keyText === want) {
      if (rest.length === 0 && element.key) return element.key.at;
      if (rest.length > 0 && element.array) {
        const nested = findInArray(content, element.array.from, element.array.to, rest);
        if (nested != null) return nested;
      }
    } else if (element.key == null && numeric != null && positional === numeric) {
      if (rest.length === 0) return element.valueAt;
      if (element.array) {
        const nested = findInArray(content, element.array.from, element.array.to, rest);
        if (nested != null) return nested;
      }
    }
    if (element.key == null) positional += 1;
    i = element.next;
  }
  return null;
}

function readElement(content: string, i: number, to: number): ArrayElement | null {
  i = skipTrivia(content, i, to);
  if (i >= to) return null;
  let key: { text: string; at: number } | null = null;
  let valueAt = i;
  if (content[i] === "'" || content[i] === '"') {
    const str = readString(content, i, to);
    if (!str) return null;
    const after = skipTrivia(content, str.to, to);
    if (content.startsWith('=>', after)) {
      key = { text: str.text, at: str.contentFrom };
      valueAt = skipTrivia(content, after + 2, to);
    }
  } else if (/[0-9]/.test(content[i] ?? '')) {
    let j = i;
    while (j < to && /[0-9]/.test(content[j] ?? '')) j += 1;
    const after = skipTrivia(content, j, to);
    if (content.startsWith('=>', after)) {
      key = { text: content.slice(i, j), at: i };
      valueAt = skipTrivia(content, after + 2, to);
    }
  }
  if (valueAt >= to) return null;
  const array = arrayBodyAt(content, valueAt, to);
  const next = array ? array.close + 1 : skipValue(content, valueAt, to);
  return { key, valueAt, array, next };
}

function arrayBodyAt(
  content: string,
  i: number,
  to: number,
): { from: number; to: number; close: number } | null {
  if (content[i] === '[') {
    const close = matchBracket(content, i, to, ']');
    if (close == null) return null;
    return { from: i + 1, to: close, close };
  }
  if (!isWordAt(content, i, 'array')) return null;
  const paren = skipTrivia(content, i + 'array'.length, to);
  if (content[paren] !== '(') return null;
  const close = matchBracket(content, paren, to, ')');
  if (close == null) return null;
  return { from: paren + 1, to: close, close };
}

/** Index of the comma or the parent closer that ends this value. Does not consume it. */
function skipValue(content: string, i: number, to: number): number {
  let depth = 0;
  while (i < to) {
    i = skipTrivia(content, i, to);
    if (i >= to) return i;
    const ch = content[i] ?? '';
    if (ch === "'" || ch === '"') {
      const str = readString(content, i, to);
      if (!str) return to;
      i = str.to;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) return i;
      depth -= 1;
      i += 1;
      continue;
    }
    if (ch === ',' && depth === 0) return i;
    i += 1;
  }
  return i;
}

/** 1-based line and 0-based column of `function $name(`. Null when the file does not declare it. */
export function phpMethodAt(content: string, name: string): { line: number; column: number } | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return null;
  const re = new RegExp(`\\bfunction\\s+${name}\\s*\\(`);
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const match = re.exec(lines[i] ?? '');
    if (!match) continue;
    const nameAt = (lines[i] ?? '').indexOf(name, match.index);
    return { line: i + 1, column: nameAt >= 0 ? nameAt : match.index };
  }
  return null;
}

/** 1-based line and 0-based column of the class/interface/trait/enum declaration. */
export function phpDeclarationAt(content: string, fqcn: string): { line: number; column: number } {
  const short = fqcn.split('\\').filter(Boolean).pop() ?? fqcn;
  const escaped = short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b(?:class|interface|trait|enum)\\s+${escaped}\\b`);
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const match = re.exec(lines[i] ?? '');
    if (!match) continue;
    const nameAt = (lines[i] ?? '').indexOf(short, match.index);
    return { line: i + 1, column: nameAt >= 0 ? nameAt : match.index };
  }
  return { line: 1, column: 0 };
}

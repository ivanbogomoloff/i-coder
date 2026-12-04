export type ConsoleCompletion = {
  label: string;
  insert: string;
  /** Start offset in the input string to replace. */
  from: number;
  /** End offset in the input string to replace. */
  to: number;
};

const JS_KEYWORDS = [
  'await',
  'async',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'of',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'yield',
];

const JS_GLOBALS = [
  'Array',
  'Boolean',
  'Date',
  'Error',
  'JSON',
  'Map',
  'Math',
  'Number',
  'Object',
  'Promise',
  'RegExp',
  'Set',
  'String',
  'Symbol',
  'console',
  'console.log',
  'console.info',
  'console.warn',
  'console.error',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
];

const SCOPE_NAMES = [
  'currentDir',
  'currentFile',
  'currentSelectionText',
  'currentCaretLineText',
  'currentClass',
  'currentMethod',
  'readFile',
  'ls',
  'files',
  'cat',
  'tail',
  'echo',
];

/** Safe globals for member completion (no eval). */
const SAFE_GLOBALS: Record<string, unknown> = {
  Array,
  Boolean,
  Date,
  Error,
  JSON,
  Map,
  Math,
  Number,
  Object,
  Promise,
  RegExp,
  Set,
  String,
  Symbol,
  console,
};

const PATH_COMMANDS = new Set(['ls', 'files', 'cat', 'tail', 'git']);
/** Do not open the popup until the current token/basename has this many characters. */
const MIN_PREFIX = 3;
const MEMBER_LIMIT = 40;
const IDENT = /^[A-Za-z_$][\w$]*$/;

export type ConsoleCompleteInput = {
  value: string;
  cursor: number;
  envKeys?: string[];
  /** REPL bindings for member completion (`t2.`). */
  env?: Record<string, unknown>;
  hasGit?: boolean;
  /** Direct children of the path prefix directory (names only; dirs end with `/`). */
  pathEntries?: string[];
};

export type MemberCompletionContext = {
  /** Expression before the final `.` (`JSON`, `t2`, `foo.bar`). */
  base: string;
  /** Incomplete member name after the last `.` (may be empty). */
  prefix: string;
  from: number;
  to: number;
};

function tokenAt(value: string, cursor: number): { text: string; from: number; to: number } {
  const left = value.slice(0, cursor);
  const m = left.match(/[A-Za-z0-9_./$-]*$/);
  const text = m?.[0] ?? '';
  const from = cursor - text.length;
  return { text, from, to: cursor };
}

function filterPrefix(candidates: string[], prefix: string): string[] {
  const lower = prefix.toLowerCase();
  return candidates.filter((c) => c.toLowerCase().startsWith(lower) && c !== prefix);
}

/** Detect `JSON.|` / `t2.h|` / `foo.bar.b|`. */
export function memberCompletionContext(
  value: string,
  cursor: number,
): MemberCompletionContext | null {
  const left = value.slice(0, cursor);
  const m = left.match(/([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.([A-Za-z_$][\w$]*)?$/);
  if (!m) return null;
  const base = m[1];
  const prefix = m[2] ?? '';
  const from = cursor - prefix.length;
  return { base, prefix, from, to: cursor };
}

/**
 * Resolve `a.b.c` from REPL env or a safe global without evaluating code.
 */
export function resolveCompletionBase(
  expr: string,
  env: Record<string, unknown> = {},
): unknown {
  const parts = expr.split('.').filter(Boolean);
  if (!parts.length) return undefined;
  const rootName = parts[0];
  let cur: unknown =
    Object.prototype.hasOwnProperty.call(env, rootName) ? env[rootName] : SAFE_GLOBALS[rootName];
  for (let i = 1; i < parts.length; i += 1) {
    if (cur == null || (typeof cur !== 'object' && typeof cur !== 'function')) return undefined;
    const key = parts[i];
    try {
      cur = (cur as Record<string, unknown>)[key];
    } catch {
      return undefined;
    }
  }
  return cur;
}

/** Own + one prototype level; skip numeric keys and constructor. */
export function memberNames(value: unknown): string[] {
  if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return [];
  const names = new Set<string>();
  const addFrom = (obj: object) => {
    let keys: string[];
    try {
      keys = Object.getOwnPropertyNames(obj);
    } catch {
      return;
    }
    for (const key of keys) {
      if (key === 'constructor') continue;
      if (/^\d+$/.test(key)) continue;
      if (!IDENT.test(key)) continue;
      names.add(key);
    }
  };
  addFrom(value as object);
  try {
    const proto = Object.getPrototypeOf(value);
    if (proto && proto !== Object.prototype && proto !== Function.prototype) {
      addFrom(proto);
    }
  } catch {
    // ignore
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/**
 * Completions for the console input. Path entries are supplied by the caller
 * only when a path context is active (lazy listing).
 */
export function consoleCompletions(input: ConsoleCompleteInput): ConsoleCompletion[] {
  const { value, cursor } = input;
  const pathCtx = pathCompletionContext(value, cursor);
  // Path argument context never falls back to JS identifiers.
  if (pathCtx) {
    if (pathCtx.prefix.length < MIN_PREFIX) return [];
    const entries = input.pathEntries ?? [];
    const { prefix, from, to, dirPrefix } = pathCtx;
    return filterPrefix(entries, prefix).map((name) => ({
      label: name,
      insert: dirPrefix + name,
      from,
      to,
    }));
  }

  const memberCtx = memberCompletionContext(value, cursor);
  if (memberCtx) {
    const base = resolveCompletionBase(memberCtx.base, input.env ?? {});
    const names = memberNames(base);
    return filterPrefix(names, memberCtx.prefix)
      .slice(0, MEMBER_LIMIT)
      .map((label) => ({
        label,
        insert: label,
        from: memberCtx.from,
        to: memberCtx.to,
      }));
  }

  const token = tokenAt(value, cursor);
  if (token.text.length < MIN_PREFIX) return [];
  const names = [
    ...JS_KEYWORDS,
    ...JS_GLOBALS,
    ...SCOPE_NAMES,
    ...(input.hasGit ? ['git'] : []),
    ...(input.envKeys ?? []),
  ];
  const unique = [...new Set(names)];
  return filterPrefix(unique, token.text).slice(0, 40).map((label) => ({
    label,
    insert: label,
    from: token.from,
    to: token.to,
  }));
}

export type PathCompletionContext = {
  /** Incomplete basename being typed. */
  prefix: string;
  /** Directory part already typed ('' or 'src/'). */
  dirPrefix: string;
  from: number;
  to: number;
  /** Directory to list relative to workspace ('' = root / currentDir for bare cmds). */
  listDir: string;
  command: string;
};

/** Detect `ls src/fo|` / `cat "src/a|` / `await cat('src/|`. */
export function pathCompletionContext(
  value: string,
  cursor: number,
): PathCompletionContext | null {
  const left = value.slice(0, cursor);

  // Shell: `ls path` / `files path` / `cat path` / `tail [-n N] path` / `git diff path`
  const shell = left.match(
    /(?:^|\s)(ls|files|cat|tail|git)\s+(?:-n\s+\d+\s+)?(?:diff\s+)?(?:"([^"]*)"|'([^']*)'|([^\s]*))$/,
  );
  if (shell) {
    const command = shell[1];
    if (!PATH_COMMANDS.has(command)) return null;
    if (command === 'git' && !/\bdiff\s+/.test(left)) return null;
    const typed = shell[2] ?? shell[3] ?? shell[4] ?? '';
    return pathParts(typed, cursor - typed.length, cursor, command);
  }

  // JS string (open or closed): ls('…') / files("…") / cat(`…`) / readFile('…
  const js = left.match(/\b(ls|files|cat|tail|readFile)\s*\(\s*(["'`])([^"'`]*)$/);
  if (js) {
    const command = js[1];
    const typed = js[3] ?? '';
    return pathParts(typed, cursor - typed.length, cursor, command);
  }

  return null;
}

function pathParts(
  typed: string,
  from: number,
  to: number,
  command: string,
): PathCompletionContext {
  const slash = typed.lastIndexOf('/');
  const dirPrefix = slash >= 0 ? typed.slice(0, slash + 1) : '';
  const prefix = slash >= 0 ? typed.slice(slash + 1) : typed;
  const listDir = dirPrefix.replace(/\/$/, '');
  return { prefix, dirPrefix, from, to, listDir, command };
}

/** Whether the current cursor position wants a directory listing. */
export function needsPathListing(value: string, cursor: number): PathCompletionContext | null {
  return pathCompletionContext(value, cursor);
}

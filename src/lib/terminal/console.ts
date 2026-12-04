/**
 * In-page JS console tabs for the web bottom panel (DevTools-style REPL).
 * Shares tab list with desktop PTY sessions via `sessions.ts`.
 */
import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { buildEditorContext } from '../automation/editor-context';
import { ui } from '../stores/app';
import type { JsRunResult } from '../automation/js-run';
import { getWorkspace } from '../fs/store';
import {
  editorPathsForConsole,
  isShellCommandLine,
  makeConsoleBindings,
  runShellCommandLine,
  type ConsoleCommandBindings,
} from './console-commands';
import { activeTerminalId, terminalTabs, type TerminalTab } from './sessions';

export type ConsoleLineKind = 'log' | 'info' | 'warn' | 'error' | 'input' | 'result' | 'system';

export type ConsoleLine = {
  id: string;
  kind: ConsoleLineKind;
  text: string;
};

/** Editor fields carried across automation → console handoff. */
export type ConsoleScope = {
  currentDir: string;
  currentFile: string;
  currentSelectionText: string;
  currentCaretLineText: string;
  currentClass: string;
  currentMethod: string;
};

type ConsoleSession = {
  lines: ConsoleLine[];
  scope: ConsoleScope;
  /** User bindings persisted across REPL inputs. */
  env: Record<string, unknown>;
};

const LINE_LIMIT = 2_000;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...args: unknown[]) => Promise<unknown>;

/** Names reserved for the runner; not stored in `env`. */
const ENV_BLOCKLIST = new Set([
  '__env',
  '__result',
  '__currentDir',
  '__currentFile',
  '__currentSelectionText',
  '__currentCaretLineText',
  '__currentClass',
  '__currentMethod',
  '__readFile',
  '__ls',
  '__files',
  '__cat',
  '__tail',
  '__echo',
  '__git',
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
  'git',
]);

const sessions = new Map<string, ConsoleSession>();
let consoleCounter = 0;
let lineCounter = 0;

/**
 * Snapshot of lines per tab. A new array is published on every change so Svelte
 * `{#each}` sees a fresh reference (in-place mutation of the session array is not enough).
 */
export const consoleLinesByTab = writable<Record<string, ConsoleLine[]>>({});

/** @deprecated Prefer `consoleLinesByTab`; kept for tests that only wait on a bump. */
export const consoleEpoch = writable(0);

function publish(id: string): void {
  const lines = sessions.get(id)?.lines.slice() ?? [];
  consoleLinesByTab.update((m) => ({ ...m, [id]: lines }));
  consoleEpoch.update((n) => n + 1);
}

function newId(prefix: string): string {
  lineCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${lineCounter}`;
}

function defaultScope(): ConsoleScope {
  return {
    currentDir: '',
    currentFile: '',
    currentSelectionText: '',
    currentCaretLineText: '',
    currentClass: '',
    currentMethod: '',
  };
}

function formatValue(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function formatConsoleArgs(args: unknown[]): string {
  return args.map((a) => (typeof a === 'string' ? a : formatValue(a))).join(' ');
}

function pushLine(session: ConsoleSession, kind: ConsoleLineKind, text: string): void {
  session.lines.push({ id: newId('line'), kind, text });
  while (session.lines.length > LINE_LIMIT) session.lines.shift();
}

/** Top-level `const|let|var name =`, `function name`, `class name` (line-anchored). */
export function extractDeclaredNames(source: string): string[] {
  const names: string[] = [];
  const patterns = [
    /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm,
    /^async\s+function\s+([A-Za-z_$][\w$]*)\s*\(/gm,
    /^function\s+([A-Za-z_$][\w$]*)\s*\(/gm,
    /^class\s+([A-Za-z_$][\w$]*)\b/gm,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source))) {
      if (!ENV_BLOCKLIST.has(m[1])) names.push(m[1]);
    }
  }
  return [...new Set(names)];
}

/** Rewrite top-level decls to assignments so they can live on the REPL `env`. */
export function rewriteTopLevelDecls(source: string): string {
  let out = source.replace(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm, '$1 =');
  out = out.replace(/^async\s+function\s+([A-Za-z_$][\w$]*)\s*\(/gm, '$1 = async function $1(');
  out = out.replace(/^function\s+([A-Za-z_$][\w$]*)\s*\(/gm, '$1 = function $1(');
  out = out.replace(/^class\s+([A-Za-z_$][\w$]*)\b/gm, '$1 = class $1');
  return out;
}

function buildReplBody(keys: string[], userBody: string): string {
  const decl = keys.length > 0 ? `let ${keys.join(', ')};` : '';
  const init = keys.length > 0 ? `({ ${keys.join(', ')} } = __env);` : '';
  const writeback = keys.map((k) => `__env[${JSON.stringify(k)}] = ${k};`).join('\n');
  return `
${decl}
${init}
const __result = await (async () => {
  ${userBody}
})();
${writeback}
return __result;
`;
}

export function getConsoleSession(id: string): ConsoleSession | null {
  return sessions.get(id) ?? null;
}

export function getConsoleLines(id: string): ConsoleLine[] {
  return sessions.get(id)?.lines.slice() ?? [];
}

export function getConsoleScope(id: string): ConsoleScope {
  return sessions.get(id)?.scope ?? defaultScope();
}

export function getConsoleEnvKeys(id: string): string[] {
  return Object.keys(getConsoleEnv(id));
}

/** Shallow copy of REPL bindings for member autocomplete. */
export function getConsoleEnv(id: string): Record<string, unknown> {
  const env = sessions.get(id)?.env;
  if (!env) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(env)) {
    if (ENV_BLOCKLIST.has(key)) continue;
    out[key] = value;
  }
  return out;
}

/** Opens a new console tab and shows the bottom panel. */
export function openConsole(opts?: { title?: string }): string {
  consoleCounter += 1;
  const id = `console_${Date.now().toString(36)}_${consoleCounter}`;
  const title = opts?.title?.trim() || tr('modules.terminal.consoleN', { n: consoleCounter });
  const tab: TerminalTab = { id, title, kind: 'console', cwd: '' };
  sessions.set(id, { lines: [], scope: defaultScope(), env: {} });
  pushLine(
    sessions.get(id)!,
    'system',
    tr('modules.console.banner'),
  );
  terminalTabs.update((tabs) => [...tabs, tab]);
  activeTerminalId.set(id);
  ui.update((u) => ({ ...u, terminalVisible: true }));
  publish(id);
  return id;
}

export function forgetConsole(id: string): void {
  sessions.delete(id);
  consoleLinesByTab.update((m) => {
    if (!(id in m)) return m;
    const next = { ...m };
    delete next[id];
    return next;
  });
  consoleEpoch.update((n) => n + 1);
}

/** Print an automation run into the console and keep its editor fields for the REPL. */
export function appendConsoleRun(
  id: string,
  result: Pick<JsRunResult, 'logs' | 'result' | 'error'>,
  scope: ConsoleScope,
): void {
  const session = sessions.get(id);
  if (!session) return;
  session.scope = {
    currentDir: scope.currentDir,
    currentFile: scope.currentFile,
    currentSelectionText: scope.currentSelectionText,
    currentCaretLineText: scope.currentCaretLineText,
    currentClass: scope.currentClass,
    currentMethod: scope.currentMethod,
  };

  const scopeLabel = scope.currentFile
    ? scope.currentFile
    : scope.currentDir || tr('modules.console.root');
  pushLine(session, 'system', `— ${scopeLabel} —`);
  for (const log of result.logs) {
    let kind: ConsoleLineKind = 'log';
    let text = log;
    if (log.startsWith('[info] ')) {
      kind = 'info';
      text = log.slice(7);
    } else if (log.startsWith('[warn] ')) {
      kind = 'warn';
      text = log.slice(7);
    } else if (log.startsWith('[error] ')) {
      kind = 'error';
      text = log.slice(8);
    }
    pushLine(session, kind, text);
  }
  if (result.error) {
    pushLine(session, 'error', result.error);
  } else if (result.result !== undefined) {
    pushLine(session, 'result', formatValue(result.result));
  }
  publish(id);
}

async function refreshScope(session: ConsoleScope): Promise<ConsoleScope> {
  const fs = getWorkspace();
  const paths = editorPathsForConsole(fs);
  const currentFile = paths.currentFile || session.currentFile;
  const currentDir = paths.currentFile
    ? paths.currentDir
    : session.currentDir || paths.currentDir;
  const editor = currentFile
    ? await buildEditorContext(currentFile)
    : {
        currentSelectionText: session.currentSelectionText,
        currentCaretLineText: session.currentCaretLineText,
        currentClass: session.currentClass,
        currentMethod: session.currentMethod,
      };
  return {
    currentDir,
    currentFile,
    currentSelectionText: editor.currentSelectionText,
    currentCaretLineText: editor.currentCaretLineText,
    currentClass: editor.currentClass,
    currentMethod: editor.currentMethod,
  };
}

async function runReplSource(
  session: ConsoleSession,
  tabId: string,
  source: string,
  asExpression: boolean,
  bindings: ConsoleCommandBindings,
): Promise<{ ok: true; value: unknown; env: Record<string, unknown> } | { ok: false; error: unknown }> {
  const rewritten = rewriteTopLevelDecls(source);
  const declared = extractDeclaredNames(source);
  const keys = [
    ...new Set(
      [...Object.keys(session.env), ...declared].filter((k) => !ENV_BLOCKLIST.has(k)),
    ),
  ];
  const userBody = asExpression ? `return (${rewritten});` : rewritten;
  const body = buildReplBody(keys, userBody);
  const workingEnv: Record<string, unknown> = { ...session.env };

  const original = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  const capture =
    (kind: ConsoleLineKind) =>
    (...args: unknown[]) => {
      pushLine(session, kind, formatConsoleArgs(args));
      publish(tabId);
    };
  console.log = capture('log');
  console.info = capture('info');
  console.warn = capture('warn');
  console.error = capture('error');

  try {
    const fn = new AsyncFunction(
      '__env',
      '__currentDir',
      '__currentFile',
      '__currentSelectionText',
      '__currentCaretLineText',
      '__currentClass',
      '__currentMethod',
      '__readFile',
      '__ls',
      '__files',
      '__cat',
      '__tail',
      '__echo',
      '__git',
      `
const currentDir = __currentDir;
const currentFile = __currentFile;
const currentSelectionText = __currentSelectionText;
const currentCaretLineText = __currentCaretLineText;
const currentClass = __currentClass;
const currentMethod = __currentMethod;
const readFile = __readFile;
const ls = __ls;
const files = __files;
const cat = __cat;
const tail = __tail;
const echo = __echo;
const git = __git;
${body}
`,
    );
    const value = await fn(
      workingEnv,
      bindings.currentDir,
      bindings.currentFile,
      session.scope.currentSelectionText,
      session.scope.currentCaretLineText,
      session.scope.currentClass,
      session.scope.currentMethod,
      bindings.readFile,
      bindings.ls,
      bindings.files,
      bindings.cat,
      bindings.tail,
      bindings.echo,
      bindings.git,
    );
    return { ok: true, value, env: workingEnv };
  } catch (error) {
    return { ok: false, error };
  } finally {
    console.log = original.log;
    console.info = original.info;
    console.warn = original.warn;
    console.error = original.error;
  }
}

/** Evaluate one REPL expression or workspace shell command. */
export async function evalConsoleInput(id: string, source: string): Promise<void> {
  const session = sessions.get(id);
  if (!session) return;
  const trimmed = source.trim();
  if (!trimmed) return;

  pushLine(session, 'input', trimmed);
  publish(id);

  session.scope = await refreshScope(session.scope);
  const fs = getWorkspace();
  const bindings = fs
    ? makeConsoleBindings(fs, session.scope.currentDir, session.scope.currentFile)
    : null;

  if (isShellCommandLine(trimmed)) {
    if (!bindings) {
      pushLine(session, 'error', tr('modules.common.openProjectFirst'));
      publish(id);
      return;
    }
    try {
      const text = await runShellCommandLine(trimmed, bindings);
      if (text !== '') pushLine(session, 'result', text);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      pushLine(session, 'error', msg);
    }
    publish(id);
    return;
  }

  if (!bindings) {
    // Pure JS without workspace still runs (Math, etc.), but workspace helpers throw.
    const stub = makeStubBindings(session.scope);
    await evalJs(session, id, trimmed, stub);
    return;
  }

  await evalJs(session, id, trimmed, bindings);
}

function makeStubBindings(scope: ConsoleScope): ConsoleCommandBindings {
  const deny = async () => {
    throw new Error(tr('modules.common.openProjectFirst'));
  };
  return {
    currentDir: scope.currentDir,
    currentFile: scope.currentFile,
    readFile: deny,
    ls: deny,
    files: deny,
    cat: deny,
    tail: deny,
    echo: (...args: unknown[]) => args.map((a) => String(a)).join(' '),
    git: deny,
  };
}

async function evalJs(
  session: ConsoleSession,
  id: string,
  trimmed: string,
  bindings: ConsoleCommandBindings,
): Promise<void> {
  const exprAttempt = await runReplSource(session, id, trimmed, true, bindings);
  if (exprAttempt.ok) {
    session.env = exprAttempt.env;
    if (exprAttempt.value !== undefined) {
      pushLine(session, 'result', formatValue(exprAttempt.value));
    }
    publish(id);
    return;
  }

  if (!isSyntaxError(exprAttempt.error)) {
    const msg =
      exprAttempt.error instanceof Error
        ? exprAttempt.error.message
        : String(exprAttempt.error);
    pushLine(session, 'error', msg);
    publish(id);
    return;
  }

  const stmtAttempt = await runReplSource(session, id, trimmed, false, bindings);
  if (stmtAttempt.ok) {
    session.env = stmtAttempt.env;
    if (stmtAttempt.value !== undefined) {
      pushLine(session, 'result', formatValue(stmtAttempt.value));
    }
    publish(id);
    return;
  }

  const msg =
    stmtAttempt.error instanceof Error
      ? stmtAttempt.error.message
      : String(stmtAttempt.error);
  const first =
    exprAttempt.error instanceof Error
      ? exprAttempt.error.message
      : String(exprAttempt.error);
  pushLine(session, 'error', msg || first);
  publish(id);
}

function isSyntaxError(error: unknown): boolean {
  if (error instanceof SyntaxError) return true;
  if (!(error instanceof Error)) return false;
  return /syntax|unexpected|invalid or unexpected/i.test(error.message);
}

export function clearConsoleSessions(): void {
  sessions.clear();
  consoleLinesByTab.set({});
  consoleEpoch.update((n) => n + 1);
}

/** True when the active bottom-panel tab is a JS console. */
export function isConsoleTab(tab: TerminalTab | null | undefined): boolean {
  return tab?.kind === 'console';
}

export function activeConsoleTab(): TerminalTab | null {
  const id = get(activeTerminalId);
  if (!id) return null;
  const tab = get(terminalTabs).find((t) => t.id === id) ?? null;
  return isConsoleTab(tab) ? tab : null;
}

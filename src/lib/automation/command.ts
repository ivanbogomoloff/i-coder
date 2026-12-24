import type { AutomationParam, AutomationScript } from './prefs';
import { tr } from '../i18n';
import { isValidParamKey } from './prefs';
import { joinAbsPath } from '../fs/preview';
import {
  EMPTY_EDITOR_CONTEXT,
  type AutomationEditorContext,
} from './editor-context';

const RESERVED_ENV = new Set([
  'CURRENT_DIR',
  'CURRENT_FILE',
  'CURRENT_SELECTION_TEXT',
  'CURRENT_CARET_LINE_TEXT',
  'CURRENT_CLASS',
  'CURRENT_METHOD',
]);

/** POSIX single-quote escape for shell literals. */
export function shQuote(value: string): string {
  if (value === '') return "''";
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** PowerShell single-quote escape: apostrophe is doubled. */
export function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function isWindowsDesktop(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Win/i.test(navigator.platform) || /Windows/i.test(navigator.userAgent);
}

function envAssignments(
  params: Record<string, string>,
  currentDir: string,
  currentFile: string,
  editor: AutomationEditorContext,
  windows: boolean,
): string {
  const quote = windows ? psQuote : shQuote;
  const assign = (key: string, value: string) =>
    windows ? `$env:${key} = ${quote(value)}` : `${key}=${quote(value)}`;
  const parts: string[] = [
    assign('CURRENT_DIR', currentDir),
    assign('CURRENT_FILE', currentFile),
    assign('CURRENT_SELECTION_TEXT', editor.currentSelectionText),
    assign('CURRENT_CARET_LINE_TEXT', editor.currentCaretLineText),
    assign('CURRENT_CLASS', editor.currentClass),
    assign('CURRENT_METHOD', editor.currentMethod),
  ];
  for (const [key, value] of Object.entries(params)) {
    if (!isValidParamKey(key) || RESERVED_ENV.has(key)) continue;
    parts.push(assign(key, value));
  }
  return windows ? parts.join('; ') : parts.join(' ');
}

function resolveScriptAbs(rootPath: string, scriptPath: string): string {
  const trimmed = scriptPath.trim();
  if (!trimmed) throw new Error(tr('modules.common.scriptPath'));
  if (trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)) return trimmed;
  return joinAbsPath(rootPath, trimmed);
}

function pickHeredocMarker(source: string): string {
  let marker = 'ICODER_JS';
  let n = 0;
  while (source.includes(marker)) {
    n += 1;
    marker = `ICODER_JS_${n}`;
  }
  return marker;
}

/** Escape a JS string for embedding as a single-quoted literal. */
function jsSingleQuoted(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n')}'`;
}

/**
 * Desktop Node wrapper: same bindings as web JS.
 * `files(path?)` lists one directory lazily ('' / omitted → currentDir).
 */
function buildNodeWrapper(
  source: string,
  currentDir: string,
  currentFile: string,
  editor: AutomationEditorContext,
): string {
  const marker = pickHeredocMarker(source);
  const body = [
    "const fs = require('fs');",
    "const path = require('path');",
    'function fileExt(name) {',
    "  const i = name.lastIndexOf('.');",
    '  return i > 0 ? name.slice(i + 1) : "";',
    '}',
    'function toInfo(rel) {',
    "  const norm = String(rel || '').replace(/\\\\/g, '/').replace(/^\\/+/, '');",
    "  const name = norm.includes('/') ? norm.slice(norm.lastIndexOf('/') + 1) : norm;",
    '  return { name, path: norm, ext: fileExt(name) };',
    '}',
    'function files(dirPath) {',
    '  const root = process.cwd();',
    "  const raw = dirPath == null || dirPath === '' ? currentDir : String(dirPath);",
    "  const rel = String(raw || '').replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');",
    '  const abs = rel ? path.resolve(root, rel) : root;',
    '  let st;',
    '  try { st = fs.statSync(abs); } catch { return []; }',
    '  if (st.isFile()) return [toInfo(rel)];',
    '  if (!st.isDirectory()) return [];',
    '  let entries;',
    '  try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return []; }',
    '  const out = [];',
    '  for (const ent of entries) {',
    '    if (!ent.isFile()) continue;',
    "    const childRel = rel ? rel + '/' + ent.name : ent.name;",
    '    out.push(toInfo(childRel));',
    '  }',
    '  return out;',
    '}',
    'function readFile(filePath) {',
    "  const rel = String(filePath || '').replace(/\\\\/g, '/').replace(/^\\/+/, '');",
    "  if (!rel) throw new Error('Путь пуст');",
    "  return fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');",
    '}',
    `const currentDir = ${jsSingleQuoted(currentDir)};`,
    `const currentFile = ${jsSingleQuoted(currentFile)};`,
    `const currentSelectionText = ${jsSingleQuoted(editor.currentSelectionText)};`,
    `const currentCaretLineText = ${jsSingleQuoted(editor.currentCaretLineText)};`,
    `const currentClass = ${jsSingleQuoted(editor.currentClass)};`,
    `const currentMethod = ${jsSingleQuoted(editor.currentMethod)};`,
    'function toast(message, opts) {',
    "  const text = typeof message === 'string' ? message : String(message);",
    "  console.log('[toast]', text, opts || '');",
    '}',
    'function openChat(prompt, title) {',
    "  console.log('[openChat]', prompt, title || '');",
    '}',
    'const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;',
    `const fn = new AsyncFunction('currentDir', 'currentFile', 'currentSelectionText', 'currentCaretLineText', 'currentClass', 'currentMethod', 'files', 'readFile', 'toast', 'openChat', ${jsSingleQuoted(source)});`,
    'Promise.resolve(fn(currentDir, currentFile, currentSelectionText, currentCaretLineText, currentClass, currentMethod, files, readFile, toast, openChat)).then((code) => {',
    '  if (code === 1) process.exit(1);',
    '}).catch((err) => {',
    '  console.error(err);',
    '  process.exit(1);',
    '});',
  ].join('\n');
  return `node <<'${marker}'\n${body}\n${marker}`;
}

export type BuildCommandInput = {
  script: Pick<AutomationScript, 'lang' | 'mode' | 'script' | 'scriptPath'>;
  rootPath: string;
  /** Directory for $CURRENT_DIR / currentDir ('' = project root). */
  currentDir: string;
  /** File for $CURRENT_FILE / currentFile when launched on a file; otherwise ''. */
  currentFile: string;
  editorContext?: AutomationEditorContext;
  params: Record<string, string>;
  /** Inline JS source when mode is file and the caller already read the file. */
  inlineSource?: string;
};

/**
 * One shell line for the desktop user terminal.
 * Runs in a subshell so the open terminal cwd stays put; inside, cwd is the project root.
 */
export function buildDesktopCommand(input: BuildCommandInput): string {
  const { script, rootPath, currentDir, currentFile, params } = input;
  const editor = input.editorContext ?? EMPTY_EDITOR_CONTEXT;
  if (!rootPath.trim()) throw new Error(tr('modules.automation.needFolder'));

  const windows = isWindowsDesktop();
  let inner: string;

  if (script.lang === 'shell') {
    const env = envAssignments(params, currentDir, currentFile, editor, windows);
    if (script.mode === 'file') {
      const abs = resolveScriptAbs(rootPath, script.scriptPath);
      inner = windows ? `${env}; & ${psQuote(abs)}` : `${env} ${shQuote(abs)}`;
    } else {
      const body = script.script;
      if (!body.trim()) throw new Error(tr('modules.common.scriptEmpty'));
      inner = windows ? `${env}; ${body}` : `${env} bash -c ${shQuote(body)}`;
    }
  } else {
    const source =
      script.mode === 'file'
        ? (input.inlineSource ?? '')
        : script.script;
    if (!source.trim()) throw new Error(tr('modules.common.scriptEmpty'));
    inner = buildNodeWrapper(source, currentDir, currentFile, editor);
  }

  if (windows) {
    return `Push-Location ${psQuote(rootPath)}; ${inner}; Pop-Location`;
  }
  return `(cd ${shQuote(rootPath)} && ${inner})`;
}

export function paramsFromScript(
  script: Pick<AutomationScript, 'params'>,
  overrides?: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of script.params) {
    if (!isValidParamKey(p.key)) continue;
    out[p.key] = overrides?.[p.key] ?? p.value;
  }
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (!isValidParamKey(key)) continue;
      out[key] = value;
    }
  }
  return out;
}

export function validateParamsList(params: AutomationParam[]): string | null {
  const seen = new Set<string>();
  for (const p of params) {
    const key = p.key.trim();
    if (!key) continue;
    if (!isValidParamKey(key)) return tr('modules.automation.badKey', { key });
    if (RESERVED_ENV.has(key)) return tr('modules.automation.reservedKey', { key });
    if (seen.has(key)) return tr('modules.automation.dupKey', { key });
    seen.add(key);
  }
  return null;
}

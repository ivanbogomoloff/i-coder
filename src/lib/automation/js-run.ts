import type { ProjectFs } from '../fs/workspace';
import { tr } from '../i18n';
import { requestOpenChat } from '../stores/chat-sessions';
import { emitToast, normalizeToastPosition, type ToastOpts, type ToastVariant } from '../toast';
import type { AutomationScript } from './prefs';
import {
  makeAutomationFiles,
  makeAutomationReadFile,
} from './files';
import {
  EMPTY_EDITOR_CONTEXT,
  type AutomationEditorContext,
} from './editor-context';

export type JsRunResult = {
  logs: string[];
  result: unknown;
  error: string | null;
};

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...args: unknown[]) => Promise<unknown>;

const TOAST_VARIANTS = new Set<ToastVariant>(['default', 'error', 'info']);

/** `toast(message, opts?)` binding for JS automations (web and desktop in-page). */
export function makeAutomationToast(): (message: unknown, opts?: unknown) => void {
  return (message: unknown, opts?: unknown) => {
    const text = typeof message === 'string' ? message : safeStringify(message);
    emitToast(text, parseToastOpts(opts));
  };
}

/** `openChat(prompt, tabName)` — new chat tab with draft text. */
export function makeAutomationOpenChat(): (prompt: unknown, title?: unknown) => void {
  return (prompt: unknown, title?: unknown) => {
    requestOpenChat(prompt, title);
  };
}

function parseToastOpts(raw: unknown): ToastOpts | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const opts: ToastOpts = {};
  if (rec.sticky === true) opts.sticky = true;
  if (typeof rec.variant === 'string' && TOAST_VARIANTS.has(rec.variant as ToastVariant)) {
    opts.variant = rec.variant as ToastVariant;
  }
  if (typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs) && rec.durationMs >= 0) {
    opts.durationMs = rec.durationMs;
  }
  if (rec.position != null) opts.position = normalizeToastPosition(rec.position);
  return opts;
}

async function loadSource(
  fs: ProjectFs,
  script: Pick<AutomationScript, 'mode' | 'script' | 'scriptPath'>,
): Promise<string> {
  if (script.mode === 'inline') {
    const body = script.script;
    if (!body.trim()) throw new Error(tr('modules.common.scriptEmpty'));
    return body;
  }
  const path = script.scriptPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!path) throw new Error(tr('modules.common.scriptPath'));
  if (!/\.js$/i.test(path)) throw new Error(tr('modules.automation.webJs'));
  return fs.readFile(path);
}

/**
 * Run a JavaScript automation script in the page realm.
 */
export async function runJsInMemory(opts: {
  fs: ProjectFs;
  script: Pick<AutomationScript, 'mode' | 'script' | 'scriptPath'>;
  currentDir: string;
  currentFile: string;
  editorContext?: AutomationEditorContext;
}): Promise<JsRunResult> {
  const logs: string[] = [];
  const editor = opts.editorContext ?? EMPTY_EDITOR_CONTEXT;
  const files = makeAutomationFiles(opts.fs, opts.currentDir);
  const readFile = makeAutomationReadFile(opts.fs);
  const toast = makeAutomationToast();
  const openChat = makeAutomationOpenChat();
  try {
    const source = await loadSource(opts.fs, opts.script);

    const capture =
      (level: string) =>
      (...args: unknown[]) => {
        const line = args.map((a) => (typeof a === 'string' ? a : safeStringify(a))).join(' ');
        logs.push(level ? `[${level}] ${line}` : line);
      };

    const original = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
    };
    console.log = capture('');
    console.info = capture('info');
    console.warn = capture('warn');
    console.error = capture('error');

    try {
      const fn = new AsyncFunction(
        'currentDir',
        'currentFile',
        'currentSelectionText',
        'currentCaretLineText',
        'currentClass',
        'currentMethod',
        'files',
        'readFile',
        'toast',
        'openChat',
        source,
      );
      const result = await fn(
        opts.currentDir,
        opts.currentFile,
        editor.currentSelectionText,
        editor.currentCaretLineText,
        editor.currentClass,
        editor.currentMethod,
        files,
        readFile,
        toast,
        openChat,
      );
      return { logs, result, error: null };
    } finally {
      console.log = original.log;
      console.info = original.info;
      console.warn = original.warn;
      console.error = original.error;
    }
  } catch (err) {
    return {
      logs,
      result: undefined,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

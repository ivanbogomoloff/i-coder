import { isDesktop, terminalEnter } from '../platform/detect';
import { tr } from '../i18n';
import { getWorkspace } from '../fs/store';
import { ui } from '../stores/app';
import { ensureUserTerminal, writeTerminal } from '../terminal/sessions';
import { appendConsoleRun, openConsole } from '../terminal/console';
import { emitToast } from '../toast';
import type { AutomationScript } from './prefs';
import { buildDesktopCommand, paramsFromScript } from './command';
import { normalizeAutomationPath, resolveAutomationTarget } from './files';
import { runJsInMemory } from './js-run';
import {
  EMPTY_EDITOR_CONTEXT,
  type AutomationEditorContext,
} from './editor-context';

export type AutomationRunOutcome =
  | { kind: 'terminal'; shown: boolean }
  | { kind: 'console'; shown: boolean }
  | { kind: 'silent' }
  | { kind: 'toast'; message: string };

function workspaceRootPath(): string | null {
  const fs = getWorkspace();
  if (fs && typeof fs.rootPath === 'string' && fs.rootPath) return fs.rootPath;
  return null;
}

/** Reuse a user PTY with the same title+cwd when possible; otherwise open a new one. */
async function runInUserTerminal(
  command: string,
  cwd: string,
  title: string,
): Promise<AutomationRunOutcome> {
  const { id, created } = await ensureUserTerminal({ cwd, title });
  ui.update((u) => ({ ...u, terminalVisible: true }));
  if (created) await new Promise((r) => setTimeout(r, 30));
  writeTerminal(id, `${command}${terminalEnter()}`);
  return { kind: 'terminal', shown: true };
}

async function resolveMenuKind(
  menuPath: string,
  kind: 'file' | 'directory' | undefined,
  entryKind: (rel: string) => Promise<'file' | 'directory'>,
): Promise<'file' | 'directory'> {
  if (kind) return kind;
  const rel = normalizeAutomationPath(menuPath);
  if (!rel) return 'directory';
  try {
    return await entryKind(rel);
  } catch {
    return 'directory';
  }
}

/**
 * Run an automation script for the given menu path.
 * Resolves to `currentDir` / `currentFile` and optional editor context bindings.
 */
export async function runAutomationScript(opts: {
  script: AutomationScript;
  /** Relative path of the context-menu node (file or directory). */
  projectDir: string;
  /** When known (e.g. from the file tree); otherwise resolved via entryKind. */
  kind?: 'file' | 'directory';
  params?: Record<string, string>;
  editorContext?: AutomationEditorContext;
}): Promise<AutomationRunOutcome> {
  const fs = getWorkspace();
  if (!fs) return { kind: 'toast', message: tr('modules.common.openProjectFirst') };

  const rootPath = workspaceRootPath();
  const params = paramsFromScript(opts.script, opts.params);
  const title = opts.script.name.trim() || tr('modules.automation.title');
  const menuKind = await resolveMenuKind(opts.projectDir, opts.kind, (rel) => fs.entryKind(rel));
  const { currentDir, currentFile } = resolveAutomationTarget(opts.projectDir, menuKind);
  const editorContext = opts.editorContext ?? EMPTY_EDITOR_CONTEXT;

  if (opts.script.lang === 'shell') {
    if (!rootPath || !isDesktop()) {
      return { kind: 'toast', message: tr('modules.automation.shellDesktop') };
    }
    const command = buildDesktopCommand({
      script: opts.script,
      rootPath,
      currentDir,
      currentFile,
      editorContext,
      params,
    });
    return runInUserTerminal(command, rootPath, title);
  }

  const result = await runJsInMemory({
    fs,
    script: opts.script,
    currentDir,
    currentFile,
    editorContext,
  });

  if (result.result === 1) {
    const consoleId = openConsole({ title });
    appendConsoleRun(consoleId, result, {
      currentDir,
      currentFile,
      currentSelectionText: editorContext.currentSelectionText,
      currentCaretLineText: editorContext.currentCaretLineText,
      currentClass: editorContext.currentClass,
      currentMethod: editorContext.currentMethod,
    });
    return { kind: 'console', shown: true };
  }

  if (result.error) {
    emitToast(result.error, { variant: 'error', sticky: true });
  }

  return { kind: 'silent' };
}

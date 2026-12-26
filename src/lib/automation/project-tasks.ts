import { getWorkspace } from '../fs/store';
import { tr } from '../i18n';
import { isDesktop, terminalEnter } from '../platform/detect';
import { ui } from '../stores/app';
import { ensureUserTerminal, writeTerminal } from '../terminal/sessions';

const MAKEFILE_NAMES = ['Makefile', 'makefile', 'GNUmakefile'];
const TASKFILE_NAMES = ['Taskfile.yml', 'Taskfile.yaml', 'taskfile.yml', 'taskfile.yaml'];

const MAKE_ASSIGNMENT = /^(?:override\s+|export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*[:?+]?=/;
const MAKE_DIRECTIVE =
  /^(?:-?include|sinclude)\s|^(?:override|export|unexport|define|endef|ifeq|ifneq|ifdef|ifndef|else|endif|vpath)\b/;
const MAKE_TARGET = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const TASK_KEY = /^(?: {2}|\t)(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.:-]+)):/;

export function rootMakefileName(names: readonly string[]): string | null {
  return MAKEFILE_NAMES.find((name) => names.includes(name)) ?? null;
}

export function rootTaskfileName(names: readonly string[]): string | null {
  return TASKFILE_NAMES.find((name) => names.includes(name)) ?? null;
}

function stripMakeComment(line: string): string {
  let out = '';
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '#' && line[i - 1] !== '\\') break;
    out += line[i];
  }
  return out;
}

function makefileTargets(line: string): string[] {
  const colon = line.indexOf(':');
  if (colon <= 0) return [];
  if (line[colon + 1] === '=') return [];
  const left = line.slice(0, colon).trim();
  if (!left || left.includes('=')) return [];
  const out: string[] = [];
  for (const token of left.split(/\s+/)) {
    if (!MAKE_TARGET.test(token) || token.includes('%') || token.startsWith('.')) continue;
    out.push(token);
  }
  return out;
}

/** Rule targets from a Makefile. Skips assignments, directives, and special names. */
export function parseMakefileTargets(source: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of source.split(/\r?\n/)) {
    if (!raw || raw[0] === '\t' || raw[0] === ' ' || raw[0] === '#') continue;
    const line = stripMakeComment(raw).trim();
    if (!line || MAKE_DIRECTIVE.test(line) || MAKE_ASSIGNMENT.test(line)) continue;
    for (const target of makefileTargets(line)) {
      if (seen.has(target)) continue;
      seen.add(target);
      out.push(target);
    }
  }
  return out;
}

function taskKey(line: string): string | null {
  if (line.startsWith('    ') || line.startsWith('\t\t')) return null;
  const match = TASK_KEY.exec(line);
  const name = match?.[1] ?? match?.[2] ?? match?.[3];
  return name?.trim() || null;
}

/** Top-level task names under `tasks:` in a Taskfile. */
export function parseTaskfileTasks(source: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let inTasks = false;
  for (const raw of source.split(/\r?\n/)) {
    if (!inTasks) {
      if (/^tasks:\s*(?:#.*)?$/.test(raw)) inTasks = true;
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (raw[0] !== ' ' && raw[0] !== '\t') break;
    const name = taskKey(raw);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function isWindowsDesktop(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Win/i.test(navigator.platform) || /Windows/i.test(navigator.userAgent);
}

function shellQuote(value: string): string {
  if (isWindowsDesktop()) return `'${value.replace(/'/g, "''")}'`;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function makeTargetCommand(target: string): string {
  return `make ${shellQuote(target)}`;
}

export function taskCommand(name: string): string {
  return `task ${shellQuote(name)}`;
}

/** Run a command in the project-root terminal. Returns a toast message when it cannot. */
export async function runRootCommand(command: string, title: string): Promise<string | null> {
  const fs = getWorkspace();
  const root = fs && typeof fs.rootPath === 'string' && fs.rootPath ? fs.rootPath : null;
  if (!root || !isDesktop()) {
    return tr('modules.automation.desktopCommand');
  }
  const { id, created } = await ensureUserTerminal({ cwd: root, title });
  ui.update((u) => ({ ...u, terminalVisible: true }));
  if (created) await new Promise((r) => setTimeout(r, 30));
  writeTerminal(id, `${command}${terminalEnter()}`);
  return null;
}

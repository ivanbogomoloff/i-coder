import { get, writable } from 'svelte/store';
import { loadHandleValue, saveHandleValue } from '../fs/idb';
import { tr } from '../i18n';
import type { AutomationEditorContext } from './editor-context';

export type AutomationLang = 'js' | 'shell';
export type AutomationMode = 'inline' | 'file';
export type AutomationScope = 'off' | 'folders' | 'files' | 'all' | 'extensions';

export type AutomationParam = { key: string; value: string };

export type AutomationScript = {
  id: string;
  /** Path of the node relative to the workspace root. */
  target: string;
  name: string;
  /** On the web only `js` is saved. */
  lang: AutomationLang;
  mode: AutomationMode;
  /** Body when mode === 'inline'. */
  script: string;
  /** File path when mode === 'file'. */
  scriptPath: string;
  params: AutomationParam[];
  /** Descendants of target that also see this script. The target itself always sees it. */
  scope: AutomationScope;
  /** Extension tails without a dot; only when scope === 'extensions'. */
  extensions: string[];
  /** Show in the code editor context menu. */
  showInEditor: boolean;
  /** Show in the project-name menu in the header. Scope can stay off. */
  button: boolean;
};

/** Context-menu shortcut that opens chat with a prompt and a code mention. */
export type AutomationAiAction = {
  id: string;
  /** Menu label and the text placed in the chat composer. */
  prompt: string;
  /** Send the prompt as soon as the chat opens. */
  runImmediately: boolean;
};

export type AutomationPrefs = {
  enabled: boolean;
  scripts: AutomationScript[];
  aiActions: AutomationAiAction[];
  /** Show Makefile targets in the project-name menu. */
  useMakefile: boolean;
  /** Show Taskfile tasks in the project-name menu. */
  useTaskfile: boolean;
};

export const DEFAULT_AI_MENU_ACTIONS: AutomationAiAction[] = [
  { id: 'ai_explain', prompt: 'Что делает этот код?', runImmediately: false },
  { id: 'ai_improve', prompt: 'Улучши этот код', runImmediately: false },
];

const BUILTIN_AI_PROMPTS = {
  ai_explain: {
    key: 'settings.automation.ai.explain',
    canonical: 'Что делает этот код?',
  },
  ai_improve: {
    key: 'settings.automation.ai.improve',
    canonical: 'Улучши этот код',
  },
} as const;

function builtinAiPrompt(id: string) {
  return id === 'ai_explain' || id === 'ai_improve' ? BUILTIN_AI_PROMPTS[id] : null;
}

/** Built-in prompts follow the UI language. A custom prompt stays as the user saved it. */
export function aiActionText(action: Pick<AutomationAiAction, 'id' | 'prompt'>): string {
  const builtin = builtinAiPrompt(action.id);
  const prompt = action.prompt.trim();
  if (builtin && (prompt === builtin.canonical || prompt === tr(builtin.key))) return tr(builtin.key);
  return prompt;
}

/** Keep the stored built-in phrase stable so a language switch can translate it again. */
export function canonicalAiPrompt(id: string, prompt: string): string {
  const builtin = builtinAiPrompt(id);
  const trimmed = prompt.trim();
  if (builtin && (trimmed === builtin.canonical || trimmed === tr(builtin.key))) return builtin.canonical;
  return trimmed;
}

export type AutomationRunRequest = {
  script: AutomationScript;
  path: string;
  /** Omitted when the caller does not know file vs directory; the runner resolves it. */
  kind?: 'file' | 'directory';
  editorContext?: AutomationEditorContext;
};

function defaultAiActions(): AutomationAiAction[] {
  return DEFAULT_AI_MENU_ACTIONS.map((action) => ({ ...action }));
}

const DEFAULT: AutomationPrefs = {
  enabled: false,
  scripts: [],
  aiActions: defaultAiActions(),
  useMakefile: false,
  useTaskfile: false,
};

const SCOPES = new Set<AutomationScope>(['off', 'folders', 'files', 'all', 'extensions']);
const PARAM_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const automationPrefs = writable<AutomationPrefs>({ ...DEFAULT, scripts: [] });

/** Request from the file tree to open the create form with a prefilled target. */
export const automationFormRequest = writable<{ target: string } | null>(null);

/** Request to run a script (params dialog / execute live in AutomationRunHost). */
export const automationRunRequest = writable<AutomationRunRequest | null>(null);

function prefsKey(projectKey: string): string {
  return `automationPrefs:${projectKey}`;
}

export function normalizeRelPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

export function normalizeExtensions(raw: string | string[]): string[] {
  const parts = Array.isArray(raw) ? raw : raw.split(/[,;\s]+/);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const ext = part.trim().replace(/^\./, '').toLowerCase();
    if (!ext || seen.has(ext)) continue;
    seen.add(ext);
    out.push(ext);
  }
  return out;
}

function fileExt(path: string): string {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  return name.slice(dot + 1).toLowerCase();
}

function isDescendant(ancestor: string, path: string): boolean {
  if (!ancestor) return path !== '';
  return path.startsWith(`${ancestor}/`);
}

function parseParams(value: unknown): AutomationParam[] {
  if (!Array.isArray(value)) return [];
  const out: AutomationParam[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.key === 'string' ? rec.key.trim() : '';
    const val = typeof rec.value === 'string' ? rec.value : '';
    if (!PARAM_KEY.test(key)) continue;
    out.push({ key, value: val });
  }
  return out;
}

function parseScript(value: unknown): AutomationScript | null {
  if (!value || typeof value !== 'object') return null;
  const rec = value as Record<string, unknown>;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  const name = typeof rec.name === 'string' ? rec.name.trim() : '';
  const target = typeof rec.target === 'string' ? normalizeRelPath(rec.target) : '';
  if (!id || !name) return null;
  const lang: AutomationLang = rec.lang === 'shell' ? 'shell' : 'js';
  const mode: AutomationMode = rec.mode === 'file' ? 'file' : 'inline';
  const script = typeof rec.script === 'string' ? rec.script : '';
  const scriptPath = typeof rec.scriptPath === 'string' ? rec.scriptPath.trim() : '';
  const scope: AutomationScope = SCOPES.has(rec.scope as AutomationScope)
    ? (rec.scope as AutomationScope)
    : 'off';
  const extensions = normalizeExtensions(
    Array.isArray(rec.extensions)
      ? (rec.extensions as unknown[]).filter((x): x is string => typeof x === 'string')
      : typeof rec.extensions === 'string'
        ? rec.extensions
        : [],
  );
  return {
    id,
    target,
    name,
    lang,
    mode,
    script,
    scriptPath,
    params: parseParams(rec.params),
    scope,
    extensions: scope === 'extensions' ? extensions : [],
    showInEditor: rec.showInEditor === true,
    button: rec.button === true,
  };
}

function parseAiAction(value: unknown): AutomationAiAction | null {
  if (!value || typeof value !== 'object') return null;
  const rec = value as Record<string, unknown>;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim() : '';
  if (!id || !prompt) return null;
  return { id, prompt, runImmediately: rec.runImmediately === true };
}

/**
 * Missing or non-array `aiActions` means the project has never saved the field,
 * so the two built-in prompts apply. An explicit empty array stays empty.
 */
function parseAiActions(rec: Record<string, unknown>): AutomationAiAction[] {
  if (!Object.prototype.hasOwnProperty.call(rec, 'aiActions') || !Array.isArray(rec.aiActions)) {
    return defaultAiActions();
  }
  const out: AutomationAiAction[] = [];
  for (const item of rec.aiActions) {
    const action = parseAiAction(item);
    if (action) out.push(action);
  }
  return out;
}

function parsePrefs(raw: unknown): AutomationPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT, scripts: [], aiActions: defaultAiActions() };
  const rec = raw as Record<string, unknown>;
  const scripts: AutomationScript[] = [];
  if (Array.isArray(rec.scripts)) {
    for (const item of rec.scripts) {
      const script = parseScript(item);
      if (script) scripts.push(script);
    }
  }
  return {
    enabled: rec.enabled === true,
    scripts,
    aiActions: parseAiActions(rec),
    useMakefile: rec.useMakefile === true,
    useTaskfile: rec.useTaskfile === true,
  };
}

export function isValidParamKey(key: string): boolean {
  return PARAM_KEY.test(key);
}

/**
 * Whether `script` appears in the context menu for `path`.
 * The script's own target always matches; scope covers descendants.
 */
export function scriptMatchesPath(
  script: AutomationScript,
  path: string,
  kind: 'file' | 'directory',
): boolean {
  const target = normalizeRelPath(script.target);
  const p = normalizeRelPath(path);
  if (p === target) return true;
  if (!isDescendant(target, p)) return false;
  switch (script.scope) {
    case 'off':
      return false;
    case 'folders':
      return kind === 'directory';
    case 'files':
      return kind === 'file';
    case 'all':
      return true;
    case 'extensions':
      if (kind !== 'file') return false;
      if (!script.extensions.length) return false;
      return script.extensions.includes(fileExt(p));
    default:
      return false;
  }
}

/**
 * Scripts visible for a node: own first, then inherited from nearest ancestor.
 * Within each group, order matches prefs.scripts.
 */
export function scriptsForPath(
  prefs: AutomationPrefs,
  path: string,
  kind: 'file' | 'directory',
): AutomationScript[] {
  if (!prefs.enabled) return [];
  const p = normalizeRelPath(path);
  const own: AutomationScript[] = [];
  const inherited: AutomationScript[] = [];
  for (const script of prefs.scripts) {
    if (!scriptMatchesPath(script, p, kind)) continue;
    if (normalizeRelPath(script.target) === p) own.push(script);
    else inherited.push(script);
  }
  inherited.sort((a, b) => {
    const da = normalizeRelPath(a.target).length;
    const db = normalizeRelPath(b.target).length;
    return db - da;
  });
  return [...own, ...inherited];
}

/** Scripts that appear in the code editor context menu for a file. */
export function scriptsForEditor(prefs: AutomationPrefs, filePath: string): AutomationScript[] {
  return scriptsForPath(prefs, filePath, 'file').filter((s) => s.showInEditor);
}

/** Scripts shown in the project-name menu. Order matches prefs.scripts. */
export function buttonScripts(prefs: AutomationPrefs): AutomationScript[] {
  if (!prefs.enabled) return [];
  return prefs.scripts.filter((s) => s.button);
}

export async function loadAutomationPrefs(projectKey: string): Promise<AutomationPrefs> {
  const raw = await loadHandleValue(prefsKey(projectKey));
  const prefs = parsePrefs(raw);
  automationPrefs.set(prefs);
  return prefs;
}

export async function saveAutomationPrefs(projectKey: string, prefs: AutomationPrefs): Promise<void> {
  const normalized: AutomationPrefs = {
    enabled: prefs.enabled === true,
    scripts: prefs.scripts.map((s) => ({
      ...s,
      target: normalizeRelPath(s.target),
      name: s.name.trim(),
      extensions: s.scope === 'extensions' ? normalizeExtensions(s.extensions) : [],
      params: s.params.filter((p) => isValidParamKey(p.key)),
      showInEditor: s.showInEditor === true,
      button: s.button === true,
    })),
    aiActions: (prefs.aiActions ?? []).flatMap((action) => {
      const id = action.id.trim();
      const prompt = action.prompt.trim();
      if (!id || !prompt) return [];
      return [{ id, prompt, runImmediately: action.runImmediately === true }];
    }),
    useMakefile: prefs.useMakefile === true,
    useTaskfile: prefs.useTaskfile === true,
  };
  await saveHandleValue(prefsKey(projectKey), normalized);
  automationPrefs.set(normalized);
}

export function resetAutomationPrefs(): void {
  automationPrefs.set({ ...DEFAULT, scripts: [], aiActions: defaultAiActions() });
  automationFormRequest.set(null);
  automationRunRequest.set(null);
}

export function requestAutomationForm(target: string): void {
  automationFormRequest.set({ target: normalizeRelPath(target) });
}

export function requestAutomationRun(req: AutomationRunRequest): void {
  automationRunRequest.set(req);
}

export function createScriptId(): string {
  return `auto_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createAiActionId(): string {
  return `ai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function getAutomationPrefs(): AutomationPrefs {
  return get(automationPrefs);
}

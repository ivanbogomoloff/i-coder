import {
  LSPClient,
  LSPPlugin,
  Workspace,
  hoverTooltips,
  serverDiagnostics,
  signatureHelp,
  type WorkspaceFile,
} from '@codemirror/lsp-client';
import { lintGutter } from '@codemirror/lint';
import { ChangeSet, type Extension, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { isDesktop } from '../platform/detect';
import { isBladePath, isPhpPath } from '../php/navigate';
import { ui } from '../stores/app';
import { currentProjectKey } from '../stores/project-history';
import type { ToastHandler } from '../toast';
import {
  LARAVEL_LANG,
  handlePhpDiagnostics,
  laravelDiagnosticsExtension,
  laravelMirrorClose,
  laravelMirrorSync,
  laravelNotifySaved,
  laravelNotifyWatched,
  resetLaravelCompanion,
  syncLaravelLsp,
} from './laravel';
import { unnecessaryDiagnostics } from './diagnostic-tags';
import { lspErrorText } from './error-text';
import { intelephensePhpVersionParams } from './intelephense';
import {
  isProjectLanguageOptedOut,
  loadLspActiveLangs,
  lspActiveLangs,
  lspLangVersions,
  normalizeLanguageVersion,
  resetLspActiveLangs,
  saveLspActiveLangs,
  saveLspLangVersion,
} from './prefs';
import { lspLanguageById, lspLanguageIdForPath } from './registry';
import { validateCustomUrl, type LspConnection } from './settings';
import { lspTooltipTheme } from './tooltip-theme';
import { TauriStdioTransport, WebSocketTransport, toClientTransport, type LspTransport } from './transport';

export type LspLangStatus = {
  state: 'disabled' | 'starting' | 'ready' | 'error' | 'stopped';
  message: string;
};

/** Per-language status for the settings list and the project tab. */
export const lspStatus = writable<Record<string, LspLangStatus>>({});

/** Bumped when sessions change, so open editors reconfigure their LSP extension. */
export const lspRevision = writable(0);

type Session = {
  lang: string;
  client: LSPClient;
  transport: LspTransport;
};

type LspProject = {
  projectKey: string;
  name: string;
  rootPath: string | null;
  rootUri: string;
  onToast: ToastHandler | undefined;
};

const CONNECT_TIMEOUT_MS = 15_000;
const SHUTDOWN_TIMEOUT_MS = 2_000;

let project: LspProject | null = null;
let generation = 0;
const sessions = new Map<string, Session>();

function setStatus(lang: string, state: LspLangStatus['state'], message = '') {
  lspStatus.update((all) => ({ ...all, [lang]: { state, message } }));
}

function bump() {
  lspRevision.update((n) => n + 1);
}

function encodeRelPath(path: string): string {
  return path
    .split('/')
    .filter((part) => part !== '')
    .map((part) => encodeURIComponent(part))
    .join('/');
}

/** `file:///abs/dir` for a folder on disk; `file:///<name>` for web and cloud projects. */
function projectRootUri(name: string, rootPath: string | null): string {
  if (rootPath) {
    const normalized = rootPath.replace(/\\/g, '/');
    const absolute = normalized.startsWith('/') ? normalized : `/${normalized}`;
    // Keep the drive colon of Windows paths (`file:///C:/…`).
    const encoded = absolute
      .split('/')
      .map((part) => encodeURIComponent(part).replace(/%3A/gi, ':'))
      .join('/');
    return `file://${encoded}`;
  }
  return `file:///${encodeURIComponent(name || 'project')}`;
}

/** LSP document URI for a project-relative path, or null when no project is active. */
export function uriForPath(path: string): string | null {
  if (!project) return null;
  return `${project.rootUri}/${encodeRelPath(path)}`;
}

/** Project-relative path for a URI from the server; null when the file is outside the project. */
export function pathForUri(uri: string): string | null {
  if (!project || !uri.startsWith(`${project.rootUri}/`)) return null;
  const rest = uri.slice(project.rootUri.length + 1);
  return rest
    .split('/')
    .map((part) => decodeURIComponent(part))
    .join('/');
}

export function activeLspProjectRoot(): string | null {
  return project?.rootPath ?? null;
}

function sessionFor(path: string | null | undefined): { session: Session; uri: string; languageId: string } | null {
  if (!path || !project || path.startsWith('__remote__:')) return null;
  const uri = uriForPath(path);
  if (!uri) return null;
  const laravel = sessions.get(LARAVEL_LANG);
  // Blade is not PHP. While Laravel LSP is up it owns these files; otherwise Intelephense still can.
  if (isBladePath(path) && laravel) return { session: laravel, uri, languageId: 'blade' };
  const lang = lspLanguageIdForPath(path);
  if (isPhpPath(path)) {
    const php = sessions.get('php');
    if (php && lang) return { session: php, uri, languageId: lang.languageId };
    if (laravel) return { session: laravel, uri, languageId: 'php' };
    return null;
  }
  if (!lang) return null;
  const session = sessions.get(lang.lang);
  if (!session) return null;
  return { session, uri, languageId: lang.languageId };
}

/** Client and document for a file if its language server is running. */
export function lspClientForPath(path: string | null | undefined): { client: LSPClient; uri: string } | null {
  const hit = sessionFor(path);
  return hit ? { client: hit.session.client, uri: hit.uri } : null;
}

/** True when an LSP server is ready for the file's language. Used to switch completion sources. */
export function isLspActiveFor(path: string | null | undefined): boolean {
  if (path?.startsWith('__remote__:')) return false;
  return sessionFor(path) != null;
}

/**
 * Sanitizes markdown-rendered HTML from hover and signature help. Scripts, event handlers
 * and script-like URLs are dropped; the rest is kept as the server sent it.
 */
export function sanitizeLspHtml(html: string): string {
  if (typeof DOMParser === 'undefined') return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc
    .querySelectorAll('script,style,iframe,object,embed,link,meta,base,form,input,button,textarea,select,svg,math')
    .forEach((el) => el.remove());
  doc.body.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      const unsafeUrl = (name === 'href' || name === 'src' || name === 'xlink:href') && /^(javascript|data|vbscript):/.test(value);
      if (name.startsWith('on') || unsafeUrl) el.removeAttribute(attr.name);
    }
  });
  return doc.body.innerHTML;
}

/**
 * How to publish one editor view.
 * `incremental` — the plugin's diff starts at the document the server already has.
 * `full` — the view text moved, but that diff does not (or there is no diff). Send the whole document
 * so a later sync cannot apply the same edit again on top of the new text.
 */
export function lspSyncMode(
  fileDoc: Text,
  viewDoc: Text,
  syncedDoc: Text,
  unsyncedEmpty: boolean,
): 'incremental' | 'full' | 'idle' {
  if (syncedDoc.eq(fileDoc) && !unsyncedEmpty) return 'incremental';
  if (!viewDoc.eq(fileDoc)) return 'full';
  return 'idle';
}

/**
 * Keeps per-view tracking inside the workspace. Every attached view can publish;
 * the first one still answers `getView`. Mirrors `DefaultWorkspace` from the library, which is not exported.
 */
class LspWorkspace extends Workspace {
  files: WorkspaceFile[] = [];
  private viewsByUri = new Map<string, EditorView[]>();
  private versions = new Map<string, number>();

  constructor(
    client: LSPClient,
    private readonly role: 'php' | 'laravel' | 'other' = 'other',
  ) {
    super(client);
  }

  /** PHP buffers owned by Intelephense are copied to laravel-lsp, which has no plugin on this view. */
  private mirrorPhp(uri: string, text: string): void {
    if (this.role !== 'php') return;
    const path = pathForUri(uri);
    if (!path || !isPhpPath(path)) return;
    laravelMirrorSync(uri, 'php', text);
  }

  private nextVersion(uri: string): number {
    const next = (this.versions.get(uri) ?? -1) + 1;
    this.versions.set(uri, next);
    return next;
  }

  viewsFor(uri: string): readonly EditorView[] {
    return this.viewsByUri.get(uri) ?? [];
  }

  private attached(uri: string): { view: EditorView; plugin: LSPPlugin }[] {
    const out: { view: EditorView; plugin: LSPPlugin }[] = [];
    for (const view of this.viewsFor(uri)) {
      const plugin = LSPPlugin.get(view);
      if (plugin) out.push({ view, plugin });
    }
    return out;
  }

  /** Drop pending diffs on every view that already shows `doc`, so the next sync does not send them again. */
  private clearMatching(uri: string, doc: Text): void {
    for (const { view, plugin } of this.attached(uri)) {
      if (view.state.doc.eq(doc)) plugin.clear();
    }
  }

  syncFiles(): readonly { changes: ChangeSet; file: WorkspaceFile; prevDoc: Text }[] {
    const result: { changes: ChangeSet; file: WorkspaceFile; prevDoc: Text }[] = [];
    for (const file of this.files) {
      let chosen: { view: EditorView; plugin: LSPPlugin } | null = null;
      let mode: 'incremental' | 'full' | 'idle' = 'idle';
      for (const item of this.attached(file.uri)) {
        const itemMode = lspSyncMode(
          file.doc,
          item.view.state.doc,
          item.plugin.syncedDoc,
          item.plugin.unsyncedChanges.empty,
        );
        if (itemMode === 'incremental') {
          chosen = item;
          mode = 'incremental';
          break;
        }
        if (itemMode === 'full' && mode !== 'full') {
          chosen = item;
          mode = 'full';
        }
      }
      if (!chosen || mode === 'idle') continue;
      const prevDoc = file.doc;
      const nextDoc = chosen.view.state.doc;
      if (mode === 'full') {
        // A diff against the wrong base would be applied on top of the text the server already has.
        const replaced = ChangeSet.of([{ from: 0, to: prevDoc.length, insert: nextDoc.toString() }], prevDoc.length);
        file.doc = nextDoc;
        file.version = this.nextVersion(file.uri);
        this.publishFull(file);
        this.noteMapping(file.uri, replaced);
        this.clearMatching(file.uri, nextDoc);
        this.mirrorPhp(file.uri, nextDoc.toString());
        continue;
      }
      result.push({ changes: chosen.plugin.unsyncedChanges, file, prevDoc });
      file.doc = nextDoc;
      file.version = this.nextVersion(file.uri);
      this.clearMatching(file.uri, nextDoc);
      this.mirrorPhp(file.uri, nextDoc.toString());
    }
    return result;
  }

  /** Whole-document `didChange`. Not returned from `syncFiles`, so the client does not send it again. */
  private publishFull(file: WorkspaceFile): void {
    const support = (this.client as unknown as { supportSync?: number }).supportSync;
    if (!support) return;
    try {
      this.client.notification('textDocument/didChange', {
        textDocument: { uri: file.uri, version: file.version },
        contentChanges: [{ text: file.doc.toString() }],
      });
    } catch {
      // Server connection is gone; the status already shows it.
    }
  }

  /** Keep an in-flight `withMapping` aligned with a change that `sync` itself will not see. */
  private noteMapping(uri: string, changes: ChangeSet): void {
    const mappings = (this.client as unknown as { activeMappings?: { addChanges(uri: string, changes: ChangeSet): void }[] })
      .activeMappings;
    if (!mappings) return;
    for (const mapping of mappings) mapping.addChanges(uri, changes);
  }

  openFile(uri: string, languageId: string, view: EditorView): void {
    const views = this.viewsByUri.get(uri);
    if (views) {
      views.push(view);
      return;
    }
    const attached: EditorView[] = [view];
    this.viewsByUri.set(uri, attached);
    const file: WorkspaceFile = {
      uri,
      languageId,
      version: this.nextVersion(uri),
      doc: view.state.doc,
      getView: () => attached[0] ?? null,
    };
    this.files.push(file);
    this.client.didOpen(file);
    this.mirrorPhp(uri, view.state.doc.toString());
  }

  closeFile(uri: string, view: EditorView): void {
    const views = this.viewsByUri.get(uri);
    if (!views) return;
    const idx = views.indexOf(view);
    if (idx >= 0) views.splice(idx, 1);
    if (views.length) return;
    this.viewsByUri.delete(uri);
    this.files = this.files.filter((f) => f.uri !== uri);
    try {
      this.client.didClose(uri);
    } catch {
      // Connection already gone; the session cleanup handles the rest.
    }
    if (this.role === 'php') {
      const path = pathForUri(uri);
      if (path && isPhpPath(path)) laravelMirrorClose(uri);
    }
  }
}

function createClient(
  rootUri: string,
  opts?: { diagnostics?: 'library' | 'php' | 'laravel'; initializationOptions?: Record<string, unknown> },
): LSPClient {
  const diagnostics = opts?.diagnostics ?? 'library';
  const role = diagnostics === 'php' ? 'php' : diagnostics === 'laravel' ? 'laravel' : 'other';
  return new LSPClient({
    rootUri,
    ...(opts?.initializationOptions ? { initializationOptions: opts.initializationOptions } : {}),
    timeout: 10_000,
    sanitizeHTML: sanitizeLspHtml,
    ...(diagnostics === 'php'
      ? {
          notificationHandlers: {
            'textDocument/publishDiagnostics': (client: LSPClient, params: unknown) => handlePhpDiagnostics(client, params),
          },
        }
      : {}),
    extensions: diagnostics === 'laravel' ? [laravelDiagnosticsExtension()] : [unnecessaryDiagnostics(), serverDiagnostics()],
    workspace: (client) => new LspWorkspace(client, role),
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function startSession(lang: string, conn: LspConnection, ctx: LspProject): Promise<Session> {
  let transport: LspTransport;
  if (conn.mode === 'custom') {
    transport = new WebSocketTransport(conn.url);
  } else {
    if (!isDesktop()) throw new Error(tr('lib.lsp.desktopOnly'));
    if (!ctx.rootPath) throw new Error(tr('lib.lsp.openDiskFolder'));
    transport = new TauriStdioTransport(lang, ctx.rootPath);
  }
  await transport.start();
  const client = createClient(ctx.rootUri, { diagnostics: lang === 'php' ? 'php' : 'library' });
  const session: Session = { lang, client, transport };
  transport.onClose((reason) => onSessionClosed(session, reason));
  try {
    client.connect(toClientTransport(transport));
    await withTimeout(client.initializing, CONNECT_TIMEOUT_MS, tr('lib.lsp.initNoReply'));
    if (lang === 'php') notifyIntelephensePhpVersion(client);
  } catch (err) {
    client.disconnect();
    await transport.stop().catch(() => undefined);
    throw err;
  }
  return session;
}

/** Intelephense reads `environment.phpVersion` from `workspace/didChangeConfiguration`, not from initialize. */
function notifyIntelephensePhpVersion(client: LSPClient): void {
  const params = intelephensePhpVersionParams(get(lspLangVersions).php ?? '');
  if (!params) return;
  client.notification('workspace/didChangeConfiguration', params);
}

function onSessionClosed(session: Session, reason: string) {
  if (sessions.get(session.lang) !== session) return;
  sessions.delete(session.lang);
  try {
    session.client.disconnect();
  } catch {
    // Already disconnected.
  }
  const label = lspLanguageById(session.lang)?.server ?? session.lang;
  setStatus(session.lang, 'error', reason);
  project?.onToast?.(tr('lib.lsp.stopped', { label, reason }), { variant: 'error' });
  bump();
}

async function startLanguage(lang: string, gen: number): Promise<void> {
  const ctx = project;
  if (!ctx) return;
  const info = lspLanguageById(lang);
  if (!info) return;
  const conn = get(ui).lsp?.[lang];
  if (!conn || !conn.enabled) {
    setStatus(lang, 'disabled', tr('lib.lsp.disabled'));
    return;
  }
  if (conn.mode === 'custom') {
    const invalid = validateCustomUrl(conn.url, isDesktop());
    if (invalid) {
      setStatus(lang, 'error', invalid);
      return;
    }
  }
  setStatus(lang, 'starting');
  try {
    const session = await startSession(lang, conn, ctx);
    if (gen !== generation) {
      await disposeSession(session);
      return;
    }
    sessions.set(lang, session);
    setStatus(lang, 'ready', conn.mode === 'custom' ? conn.url : conn.path || conn.version);
    bump();
  } catch (err) {
    if (gen !== generation) return;
    const message = lspErrorText(err);
    setStatus(lang, 'error', message);
    ctx.onToast?.(`LSP ${info.server}: ${message}`, { variant: 'error' });
  }
}

async function disposeSession(session: Session): Promise<void> {
  try {
    await withTimeout(session.client.request('shutdown', null), SHUTDOWN_TIMEOUT_MS, 'shutdown');
    session.client.notification('exit', null);
  } catch {
    // Server did not answer shutdown; the transport stop below kills the process.
  }
  try {
    session.client.disconnect();
  } catch {
    // Already disconnected.
  }
  await session.transport.stop().catch(() => undefined);
}

async function stopLanguage(lang: string): Promise<void> {
  const session = sessions.get(lang);
  if (session) {
    sessions.delete(lang);
    bump();
    await disposeSession(session);
  }
  if (project) setStatus(lang, 'stopped', '');
}

/** Project the running servers belong to. Null when no project is open. */
export function lspProjectContext(): {
  projectKey: string;
  rootPath: string | null;
  rootUri: string;
  onToast?: ToastHandler;
} | null {
  if (!project) return null;
  return {
    projectKey: project.projectKey,
    rootPath: project.rootPath,
    rootUri: project.rootUri,
    onToast: project.onToast,
  };
}

export function hasLspSession(lang: string): boolean {
  return sessions.has(lang);
}

export function lspClientByLang(lang: string): LSPClient | null {
  return sessions.get(lang)?.client ?? null;
}

export function setLspStatus(lang: string, state: LspLangStatus['state'], message = ''): void {
  setStatus(lang, state, message);
}

/** Every editor view that has this document open in any running server. */
export function viewsForDocument(uri: string): EditorView[] {
  const out: EditorView[] = [];
  for (const session of sessions.values()) {
    const ws = session.client.workspace;
    if (!(ws instanceof LspWorkspace)) continue;
    for (const view of ws.viewsFor(uri)) {
      if (!out.includes(view)) out.push(view);
    }
  }
  return out;
}

/**
 * Starts a desktop stdio server that is not a row in the global LSP list.
 * `initialize` receives `initializationOptions`. Used for Laravel LSP.
 */
export async function startCompanionSession(
  lang: string,
  initializationOptions: Record<string, unknown>,
): Promise<void> {
  const ctx = project;
  if (!ctx?.rootPath) throw new Error(tr('lib.lsp.openDiskFolder'));
  if (!isDesktop()) throw new Error(tr('lib.lsp.desktopOnly'));
  const gen = generation;
  await stopLanguage(lang);
  if (gen !== generation || !project) return;
  setStatus(lang, 'starting');
  const transport = new TauriStdioTransport(lang, ctx.rootPath);
  await transport.start();
  if (gen !== generation || !project) {
    await transport.stop().catch(() => undefined);
    return;
  }
  const client = createClient(ctx.rootUri, { diagnostics: 'laravel', initializationOptions });
  const session: Session = { lang, client, transport };
  transport.onClose((reason) => onSessionClosed(session, reason));
  try {
    client.connect(toClientTransport(transport));
    await withTimeout(client.initializing, 20_000, tr('lib.lsp.initNoReply'));
  } catch (err) {
    client.disconnect();
    await transport.stop().catch(() => undefined);
    throw err;
  }
  if (gen !== generation || !project) {
    await disposeSession(session);
    return;
  }
  sessions.set(lang, session);
  setStatus(lang, 'ready', 'laravel-lsp');
  for (const file of phpBuffers()) laravelMirrorSync(file.uri, 'php', file.text);
  bump();
}

/** PHP documents already open in Intelephense, so Laravel LSP can mirror them before editors reconfigure. */
function phpBuffers(): { uri: string; text: string }[] {
  const session = sessions.get('php');
  if (!session || !(session.client.workspace instanceof LspWorkspace)) return [];
  const out: { uri: string; text: string }[] = [];
  for (const file of session.client.workspace.files) {
    const path = pathForUri(file.uri);
    if (!path || !isPhpPath(path)) continue;
    out.push({ uri: file.uri, text: file.doc.toString() });
  }
  return out;
}

export async function stopCompanionSession(lang: string): Promise<void> {
  await stopLanguage(lang);
}

export type StartProjectLspOptions = {
  /** Absolute folder on disk (desktop local project). Null for web and cloud projects. */
  rootPath: string | null;
  name: string;
  onToast?: ToastHandler;
};

/**
 * Starts the servers that are active for the open project. Called after the workspace is ready.
 * Languages without a global connection or with a failed self-check stay in `lspStatus` as error.
 */
export async function startProjectLsp(opts: StartProjectLspOptions): Promise<void> {
  await stopProjectLsp();
  const projectKey = currentProjectKey();
  if (!projectKey) return;
  const gen = ++generation;
  project = {
    projectKey,
    name: opts.name,
    rootPath: opts.rootPath,
    rootUri: projectRootUri(opts.name, opts.rootPath),
    onToast: opts.onToast,
  };
  await adoptInstalledPhp();
  const active = await loadLspActiveLangs(projectKey);
  if (gen !== generation) return;
  bump();
  await Promise.all(active.map((lang) => startLanguage(lang, gen)));
  if (gen !== generation) return;
  await syncLaravelLsp();
}

/**
 * Intelephense installed on this machine starts with the project.
 * A saved connection is left as the user set it, including a switch that is off.
 */
async function adoptInstalledPhp(): Promise<void> {
  if (!isDesktop()) return;
  const conn = get(ui).lsp?.php;
  if (conn?.checked) return;
  try {
    const { lspRegistryGet } = await import('./tauri');
    const entry = await lspRegistryGet('php');
    if (!entry?.path) return;
    ui.update((state) => ({
      ...state,
      lsp: {
        ...(state.lsp ?? {}),
        php: {
          enabled: true,
          mode: 'builtin',
          url: '',
          path: entry.path,
          version: entry.version ?? '',
          checked: true,
        },
      },
    }));
  } catch {
    // The registry is unavailable. Servers that are already configured still start.
  }
}

/** Stops every server and drops the project context. Safe to call when nothing is running. */
export async function stopProjectLsp(): Promise<void> {
  generation += 1;
  resetLaravelCompanion();
  const running = [...sessions.keys()];
  project = null;
  resetLspActiveLangs();
  lspStatus.set({});
  await Promise.all(
    running.map(async (lang) => {
      const session = sessions.get(lang);
      if (!session) return;
      sessions.delete(lang);
      await disposeSession(session);
    }),
  );
  bump();
}

/**
 * Turns a language on or off for the open project (`lspPrefs:<projectKey>`) and starts or stops
 * its server right away.
 */
export async function setProjectLanguageActive(lang: string, on: boolean): Promise<void> {
  const ctx = project;
  if (!ctx) throw new Error(tr('lib.lsp.openProject'));
  const current = get(lspActiveLangs).filter((x) => x !== lang);
  const next = on ? [...current, lang] : current;
  await saveLspActiveLangs(ctx.projectKey, next);
  if (on) {
    const gen = generation;
    await startLanguage(lang, gen);
  } else {
    await stopLanguage(lang);
  }
}

/** Saves the language version for this project and restarts a running server so the index uses it. */
export async function setProjectLanguageVersion(lang: string, version: string): Promise<void> {
  const projectKey = project?.projectKey ?? currentProjectKey();
  if (!projectKey) throw new Error(tr('lib.lsp.openProject'));
  const previous = get(lspLangVersions)[lang] ?? '';
  const next = normalizeLanguageVersion(version);
  if (previous === next) return;
  await saveLspLangVersion(projectKey, lang, next);
  if (project && sessions.has(lang)) await restartLanguage(lang);
}

/** Restarts one language after its global connection changed. */
export async function restartLanguage(lang: string): Promise<void> {
  if (!project) return;
  await stopLanguage(lang);
  const conn = get(ui).lsp?.[lang];
  if (!conn?.enabled || !conn.checked) return;
  if (!get(lspActiveLangs).includes(lang)) {
    if (await isProjectLanguageOptedOut(project.projectKey, lang)) return;
    await saveLspActiveLangs(project.projectKey, [...get(lspActiveLangs), lang]);
  }
  await startLanguage(lang, generation);
}

/** Notify the server that a document was saved. Called from `saveEditorFile`. */
export function notifyLspSaved(path: string): void {
  const hit = sessionFor(path);
  const uri = uriForPath(path);
  if (hit) {
    try {
      hit.session.client.sync();
      hit.session.client.notification('textDocument/didSave', { textDocument: { uri: hit.uri } });
    } catch {
      // Server connection is gone; the status already shows it.
    }
  }
  laravelNotifySaved(uri);
}

/** Editor views whose LSP plugin owns this project path. */
export function lspViewsForPath(path: string): readonly EditorView[] {
  const hit = sessionFor(path);
  if (!hit) return [];
  const ws = hit.session.client.workspace;
  return ws instanceof LspWorkspace ? ws.viewsFor(hit.uri) : [];
}

/** Push pending editor changes for these paths. One sync per language server. */
export function syncLspPaths(paths: readonly string[]): void {
  const seen = new Set<LSPClient>();
  for (const path of paths) {
    const hit = sessionFor(path);
    if (!hit || seen.has(hit.session.client)) continue;
    seen.add(hit.session.client);
    try {
      hit.session.client.sync();
    } catch {
      // Server connection is gone; the status already shows it.
    }
  }
}

/** FileChangeType.Changed. Tells a server that is not holding the document to re-read disk. */
const WATCHED_CHANGED = 2;

/**
 * `workspace/didChangeWatchedFiles` after a closed file was written.
 * Does not send `didSave`: that would make the server re-read disk over an open buffer that was not written.
 */
export function notifyLspWatchedChanges(paths: readonly string[]): void {
  const byClient = new Map<LSPClient, Map<string, { uri: string; type: number }>>();
  for (const path of paths) {
    const hit = sessionFor(path);
    if (!hit) continue;
    const list = byClient.get(hit.session.client) ?? new Map();
    list.set(hit.uri, { uri: hit.uri, type: WATCHED_CHANGED });
    byClient.set(hit.session.client, list);
  }
  for (const [client, changes] of byClient) {
    try {
      client.notification('workspace/didChangeWatchedFiles', { changes: [...changes.values()] });
    } catch {
      // Server connection is gone; the status already shows it.
    }
  }
  const watchedUris: string[] = [];
  for (const path of paths) {
    const uri = uriForPath(path);
    if (uri) watchedUris.push(uri);
  }
  laravelNotifyWatched(watchedUris);
}

/**
 * Extension for one editor. Empty when the file's language has no running server.
 * `languageData` completion is wired in `CodeEditor` through `serverCompletionSource`.
 */
export function lspExtensionsFor(path: string | null | undefined): Extension {
  const hit = sessionFor(path);
  if (!hit) return [];
  return [hit.session.client.plugin(hit.uri, hit.languageId), hoverTooltips(), signatureHelp(), lspTooltipTheme, lintGutter()];
}

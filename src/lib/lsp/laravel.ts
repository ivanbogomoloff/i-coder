import { snippet, type Completion, type CompletionSource } from '@codemirror/autocomplete';
import { setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { LSPClient, LSPPlugin, type LSPClientExtension } from '@codemirror/lsp-client';
import { get } from 'svelte/store';
import { isDesktop } from '../platform/detect';
import { tr } from '../i18n';
import { getWorkspace } from '../fs/store';
import { configKeyFromDiagnostic, frameworkHitAt, laravelAuthMethodKnown, resolveLaravelConfig } from '../php/navigate';
import { frameworkPrefs } from '../php/prefs';
import { completionDetail } from './completion';
import { diagnosticMarkClass } from './diagnostic-tags';
import {
  asDiagnostics,
  definitionPointsElsewhere,
  isUnresolvedSymbol,
  probeKey,
  visibleDiagnostics,
  type LspDiagnostic,
  type LspPosition,
} from './laravel-diagnostics';
import { lspErrorText } from './error-text';
import { laravelInitializationOptions } from './laravel-options';
import { fetchLspManifest } from './manifest';
import {
  hasLspSession,
  lspClientByLang,
  lspProjectContext,
  pathForUri,
  setLspStatus,
  startCompanionSession,
  stopCompanionSession,
  viewsForDocument,
} from './session';
import { lspDetect, lspInstall, lspPlatform, lspProbe, lspRegistryGet } from './tauri';

export const LARAVEL_LANG = 'laravel';

const PROBE_MS = 500;

const COMPLETION_KIND: Record<number, string> = {
  2: 'method',
  3: 'function',
  4: 'function',
  5: 'property',
  6: 'variable',
  7: 'class',
  8: 'interface',
  9: 'type',
  10: 'property',
  13: 'enum',
  14: 'keyword',
  21: 'constant',
};

type Mirror = { uri: string; languageId: string; version: number; text: string };
type Publish = { uri: string; version: number | null; diagnostics: LspDiagnostic[] };

let epoch = 0;
let activeKey = '';
const mirrors = new Map<string, Mirror>();
const phpByUri = new Map<string, LspDiagnostic[]>();
const phpVersion = new Map<string, number>();
const laravelByUri = new Map<string, LspDiagnostic[]>();
const hidden = new Set<string>();
const shown = new Set<string>();
const pending = new Set<string>();
const timers = new Set<ReturnType<typeof setTimeout>>();
const configHidden = new Set<string>();
const configShown = new Set<string>();
const configPending = new Set<string>();
let configEpoch = 0;

export function laravelDiagnosticsExtension(): LSPClientExtension {
  return {
    clientCapabilities: { textDocument: { publishDiagnostics: { versionSupport: true } } },
    notificationHandlers: {
      'textDocument/publishDiagnostics': (client, params) => handleLaravelDiagnostics(client, params),
    },
  };
}

/** Latest Intelephense diagnostics for a document, or null before the first publish. */
export function phpDiagnosticsFor(uri: string): { version: number; diagnostics: readonly LspDiagnostic[] } | null {
  if (!phpByUri.has(uri)) return null;
  return { version: phpVersion.get(uri) ?? 0, diagnostics: phpByUri.get(uri) ?? [] };
}

/**
 * Intelephense diagnostics. The library draws them.
 * This module replaces that set only when Laravel added its own diagnostics or hid a symbol it recognized.
 */
export function handlePhpDiagnostics(client: LSPClient, params: unknown): boolean {
  const parsed = parsePublish(params);
  if (!parsed) return false;
  if (!versionMatches(client, parsed.uri, parsed.version)) return false;
  const version = parsed.version ?? fileVersion(client, parsed.uri);
  phpByUri.set(parsed.uri, parsed.diagnostics);
  phpVersion.set(parsed.uri, version);
  if (!hasLspSession(LARAVEL_LANG)) return false;
  scheduleProbes(parsed.uri, version, parsed.diagnostics);
  if (!ownsDiagnostics(parsed.uri, version)) return false;
  return renderUri(parsed.uri);
}

function handleLaravelDiagnostics(client: LSPClient, params: unknown): boolean {
  const parsed = parsePublish(params);
  if (!parsed) return true;
  if (!laravelVersionOk(client, parsed.uri, parsed.version)) return true;
  laravelByUri.set(parsed.uri, parsed.diagnostics);
  renderUri(parsed.uri);
  return true;
}

/** Copy of a PHP buffer for the Laravel server, which does not own the editor plugin. */
export function laravelMirrorSync(uri: string, languageId: string, text: string): void {
  const client = lspClientByLang(LARAVEL_LANG);
  if (!client) return;
  const existing = mirrors.get(uri);
  if (!existing) {
    mirrors.set(uri, { uri, languageId, version: 0, text });
    notify(client, 'textDocument/didOpen', {
      textDocument: { uri, languageId, version: 0, text },
    });
    recheckPhpUri(uri);
    return;
  }
  if (existing.text === text) return;
  existing.version += 1;
  existing.text = text;
  notify(client, 'textDocument/didChange', {
    textDocument: { uri, version: existing.version },
    contentChanges: [{ text }],
  });
}

export function laravelMirrorClose(uri: string): void {
  if (!mirrors.delete(uri)) return;
  const client = lspClientByLang(LARAVEL_LANG);
  if (!client) return;
  notify(client, 'textDocument/didClose', { textDocument: { uri } });
}

export function laravelNotifySaved(uri: string | null): void {
  if (!uri || !mirrors.has(uri)) return;
  const client = lspClientByLang(LARAVEL_LANG);
  if (!client) return;
  notify(client, 'textDocument/didSave', { textDocument: { uri } });
}

export function laravelNotifyWatched(uris: readonly string[]): void {
  const client = lspClientByLang(LARAVEL_LANG);
  if (client) {
    const changes = uris.filter((uri) => mirrors.has(uri)).map((uri) => ({ uri, type: 2 }));
    if (changes.length > 0) notify(client, 'workspace/didChangeWatchedFiles', { changes });
  }
  if (!uris.some(isConfigPhp)) return;
  clearConfigProbes();
  for (const uri of laravelByUri.keys()) renderUri(uri);
}

function isConfigPhp(uri: string): boolean {
  const path = pathForUri(uri)?.replace(/\\/g, '/');
  return !!path && path.startsWith('config/') && path.endsWith('.php');
}

/** Drop Laravel LSP tracking. The process itself is stopped with the other sessions. */
export function resetLaravelCompanion(): void {
  epoch += 1;
  activeKey = '';
  mirrors.clear();
  phpByUri.clear();
  phpVersion.clear();
  laravelByUri.clear();
  clearProbes();
}

/**
 * Install (registry, PATH, then the manifest) and start laravel-lsp when the project asks for it.
 * A change of PHP mode or command restarts the process: options are read only in `initialize`.
 */
export async function syncLaravelLsp(): Promise<void> {
  const my = ++epoch;
  const prefs = get(frameworkPrefs);
  const ctx = lspProjectContext();
  if (!ctx || !prefs.laravel || !prefs.laravelLsp) {
    activeKey = '';
    await stopCompanionSession(LARAVEL_LANG);
    if (my !== epoch) return;
    if (ctx) showRawPhpDiagnostics();
    return;
  }
  if (!isDesktop() || !ctx.rootPath) {
    activeKey = '';
    await stopCompanionSession(LARAVEL_LANG);
    if (my !== epoch) return;
    showRawPhpDiagnostics();
    setLspStatus(
      LARAVEL_LANG,
      'error',
      tr('settings.frameworks.desktopOnly'),
    );
    return;
  }
  const init = laravelInitializationOptions(prefs);
  if (!init.ok) {
    activeKey = '';
    await stopCompanionSession(LARAVEL_LANG);
    if (my !== epoch) return;
    showRawPhpDiagnostics();
    setLspStatus(LARAVEL_LANG, 'error', init.error);
    return;
  }
  const key = JSON.stringify(init.options);
  if (key === activeKey && hasLspSession(LARAVEL_LANG)) return;
  await stopCompanionSession(LARAVEL_LANG);
  clearProbes();
  mirrors.clear();
  laravelByUri.clear();
  if (my !== epoch || !lspProjectContext()) return;
  setLspStatus(LARAVEL_LANG, 'starting', tr('settings.frameworks.checking'));
  try {
    await ensureLaravelBinary();
    if (my !== epoch || !lspProjectContext()) return;
    await startCompanionSession(LARAVEL_LANG, init.options);
    if (my !== epoch || !hasLspSession(LARAVEL_LANG)) return;
    activeKey = key;
  } catch (err) {
    if (my !== epoch) return;
    activeKey = '';
    const message = lspErrorText(err);
    setLspStatus(LARAVEL_LANG, 'error', message);
    ctx.onToast?.(`Laravel LSP: ${message}`, { variant: 'error' });
  }
}

/**
 * Characters that should ask Laravel LSP for completions.
 * Matches its `completionProvider.triggerCharacters` plus word chars for continued typing.
 */
export const LARAVEL_COMPLETION_TRIGGERS = /[A-Za-z0-9_>'":(.|@-]/;

/** True when the last typed character should trigger a Laravel completion request. */
export function isLaravelCompletionTrigger(ch: string): boolean {
  return ch.length === 1 && LARAVEL_COMPLETION_TRIGGERS.test(ch);
}

/** Completions from Laravel LSP when the editor plugin belongs to another server. */
export const laravelCompletionSource: CompletionSource = (context) => {
  const plugin = context.view && LSPPlugin.get(context.view);
  const client = lspClientByLang(LARAVEL_LANG);
  if (!plugin || !client || plugin.client === client) return null;
  if (!mirrors.has(plugin.uri)) return null;
  const trigger = context.state.sliceDoc(context.pos - 1, context.pos);
  if (!context.explicit && trigger && !isLaravelCompletionTrigger(trigger)) return null;
  try {
    plugin.client.sync();
  } catch {
    return null;
  }
  const params = {
    textDocument: { uri: plugin.uri },
    position: plugin.toPosition(context.pos),
    context: context.explicit
      ? { triggerKind: 1 }
      : { triggerKind: 2, triggerCharacter: trigger },
  };
  return client.request<typeof params, unknown>('textDocument/completion', params).then(
    (result) => mapCompletions(context.state, context.pos, result),
    () => null,
  );
};

/**
 * Definition from Laravel LSP. Null when this client already owns the editor,
 * so the caller asks that server itself.
 */
export async function laravelDefinitionAt(
  uri: string,
  position: LspPosition,
  owner: LSPClient,
): Promise<unknown | null> {
  const client = lspClientByLang(LARAVEL_LANG);
  if (!client || client === owner) return null;
  if (!mirrors.has(uri) && !client.workspace.getFile(uri)) return null;
  try {
    client.sync();
    return await client.request<Record<string, unknown>, unknown>('textDocument/definition', {
      textDocument: { uri },
      position,
    });
  } catch {
    return null;
  }
}

async function ensureLaravelBinary(): Promise<void> {
  const existing = await lspRegistryGet(LARAVEL_LANG);
  if (existing?.path) return;
  let found: { path: string }[] = [];
  try {
    found = await lspDetect(LARAVEL_LANG);
  } catch {
    found = [];
  }
  if (found[0]) {
    const probe = await lspProbe(LARAVEL_LANG, found[0].path);
    if (probe.ok) return;
  }
  const platform = await lspPlatform();
  const manifest = await fetchLspManifest(platform);
  const entry = manifest.find((item) => item.key === LARAVEL_LANG);
  if (!entry) throw new Error(tr('settings.frameworks.notPublished'));
  setLspStatus(LARAVEL_LANG, 'starting', tr('settings.frameworks.downloading'));
  await lspInstall(entry);
}

function recheckPhpUri(uri: string): void {
  if (!hasLspSession(LARAVEL_LANG)) return;
  const diagnostics = phpByUri.get(uri);
  if (!diagnostics) return;
  scheduleProbes(uri, phpVersion.get(uri) ?? 0, diagnostics);
}

function showRawPhpDiagnostics(): void {
  clearProbes();
  for (const [uri, diagnostics] of phpByUri) applyDiagnostics(uri, diagnostics);
}

function clearProbes(): void {
  hidden.clear();
  shown.clear();
  pending.clear();
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  clearConfigProbes();
}

function clearConfigProbes(): void {
  configEpoch += 1;
  configHidden.clear();
  configShown.clear();
  configPending.clear();
}

function configProbeId(uri: string, message: string): string {
  return `${uri}\0${message}`;
}

/**
 * `Config [key] not found` stays hidden until a read of `config/` shows the key is absent.
 * A key the static walk can find is a false alarm from the PHP index and stays hidden.
 */
function visibleLaravel(uri: string, diagnostics: readonly LspDiagnostic[]): LspDiagnostic[] {
  scheduleConfigChecks(uri, diagnostics);
  return diagnostics.filter((diagnostic) => {
    const key = configKeyFromDiagnostic(diagnostic.message);
    if (!key) return true;
    return configShown.has(configProbeId(uri, diagnostic.message));
  });
}

function scheduleConfigChecks(uri: string, diagnostics: readonly LspDiagnostic[]): void {
  for (const diagnostic of diagnostics) {
    const key = configKeyFromDiagnostic(diagnostic.message);
    if (!key) continue;
    const id = configProbeId(uri, diagnostic.message);
    if (configHidden.has(id) || configShown.has(id) || configPending.has(id)) continue;
    configPending.add(id);
    const epoch = configEpoch;
    void laravelConfigExists(key).then(
      (found) => settleConfig(uri, id, epoch, found),
      () => settleConfig(uri, id, epoch, false),
    );
  }
}

function settleConfig(uri: string, id: string, epoch: number, found: boolean): void {
  if (epoch !== configEpoch) return;
  configPending.delete(id);
  if (found) configHidden.add(id);
  else configShown.add(id);
  renderUri(uri);
}

async function laravelConfigExists(key: string): Promise<boolean> {
  const fs = getWorkspace();
  if (!fs) return false;
  const found = await resolveLaravelConfig(key, async (rel) => {
    if (!(await fs.exists(rel))) return null;
    return fs.readFile(rel);
  });
  return found != null;
}

function scheduleProbes(uri: string, version: number, diagnostics: readonly LspDiagnostic[]): void {
  if (!mirrors.has(uri)) return;
  dropStale(uri, version);
  for (const diagnostic of diagnostics) {
    if (!isUnresolvedSymbol(diagnostic.message)) continue;
    const key = probeKey(uri, version, diagnostic);
    if (hidden.has(key) || shown.has(key) || pending.has(key)) continue;
    pending.add(key);
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!pending.has(key)) return;
      pending.delete(key);
      shown.add(key);
    }, PROBE_MS);
    timers.add(timer);
    void askLaravel(uri, diagnostic).then(
      (known) => settleProbe(uri, key, timer, known),
      () => settleProbe(uri, key, timer, false),
    );
  }
}

function settleProbe(uri: string, key: string, timer: ReturnType<typeof setTimeout>, known: boolean): void {
  clearTimeout(timer);
  timers.delete(timer);
  pending.delete(key);
  if (known) {
    hidden.add(key);
    shown.delete(key);
    renderUri(uri);
    return;
  }
  if (!hidden.has(key)) shown.add(key);
}

function ownsDiagnostics(uri: string, version: number): boolean {
  if ((laravelByUri.get(uri)?.length ?? 0) > 0) return true;
  const diagnostics = phpByUri.get(uri) ?? [];
  return diagnostics.some((diagnostic) => hidden.has(probeKey(uri, version, diagnostic)));
}

async function askLaravel(uri: string, diagnostic: LspDiagnostic): Promise<boolean> {
  const mirror = mirrors.get(uri);
  const client = lspClientByLang(LARAVEL_LANG);
  if (!client || !mirror) return false;
  try {
    client.sync();
    const result = await client.request<Record<string, unknown>, unknown>('textDocument/definition', {
      textDocument: { uri },
      position: diagnostic.range.start,
    });
    if (definitionPointsElsewhere(result, uri, diagnostic.range)) return true;
  } catch {
    // The server has no definition. A known auth() method can still clear the error.
  }
  return knownAuthMethod(uri, mirror.text, diagnostic);
}

function knownAuthMethod(uri: string, text: string, diagnostic: LspDiagnostic): boolean {
  const path = pathForUri(uri);
  const pos = offsetAt(text, diagnostic.range.start);
  if (!path || pos == null) return false;
  const hit = frameworkHitAt(text, pos, path, get(frameworkPrefs));
  return hit?.kind === 'laravel-auth' && laravelAuthMethodKnown(hit.method);
}

function offsetAt(text: string, position: LspPosition): number | null {
  const lines = text.split('\n');
  if (position.line < 0 || position.line >= lines.length) return null;
  const line = lines[position.line] ?? '';
  if (position.character < 0 || position.character > line.length) return null;
  let offset = 0;
  for (let i = 0; i < position.line; i++) offset += (lines[i]?.length ?? 0) + 1;
  return offset + position.character;
}

function renderUri(uri: string): boolean {
  const hasPhp = phpByUri.has(uri);
  const php = phpByUri.get(uri) ?? [];
  const laravelRaw = laravelByUri.get(uri) ?? [];
  // An empty Laravel publish must not wipe Intelephense marks the library already drew.
  if (!hasPhp && laravelRaw.length === 0) return false;
  const version = phpVersion.get(uri) ?? 0;
  const laravel = visibleLaravel(uri, laravelRaw);
  const items = visibleDiagnostics({
    php,
    laravel,
    laravelReady: hasLspSession(LARAVEL_LANG),
    // Show the Intelephense error immediately. Drop it only after Laravel can jump to a definition.
    hold: () => false,
    hide: (diagnostic) => hidden.has(probeKey(uri, version, diagnostic)),
  });
  return applyDiagnostics(uri, items);
}

function applyDiagnostics(uri: string, items: readonly LspDiagnostic[]): boolean {
  const views = viewsForDocument(uri);
  if (views.length === 0) return false;
  let drew = false;
  for (const view of views) {
    const plugin = LSPPlugin.get(view);
    if (!plugin) continue;
    const mapped: Diagnostic[] = [];
    for (const item of items) {
      try {
        const from = plugin.unsyncedChanges.mapPos(plugin.fromPosition(item.range.start, plugin.syncedDoc));
        const to = plugin.unsyncedChanges.mapPos(plugin.fromPosition(item.range.end, plugin.syncedDoc));
        if (from > to) continue;
        const markClass = diagnosticMarkClass(item.tags);
        mapped.push({
          from,
          to,
          severity: toSeverity(item.severity),
          message: item.message,
          ...(markClass ? { markClass } : {}),
        });
      } catch {
        // The range no longer sits in the document the editor has.
      }
    }
    if (items.length > 0 && mapped.length === 0) continue;
    view.dispatch(setDiagnostics(view.state, mapped));
    drew = true;
  }
  return drew;
}

function dropStale(uri: string, version: number): void {
  const prefix = `${uri}\0`;
  const current = `${uri}\0${version}\0`;
  for (const bucket of [hidden, shown, pending]) {
    for (const key of bucket) {
      if (key.startsWith(prefix) && !key.startsWith(current)) bucket.delete(key);
    }
  }
}

function parsePublish(params: unknown): Publish | null {
  if (!params || typeof params !== 'object') return null;
  const rec = params as { uri?: unknown; version?: unknown; diagnostics?: unknown };
  if (typeof rec.uri !== 'string') return null;
  return {
    uri: rec.uri,
    version: typeof rec.version === 'number' ? rec.version : null,
    diagnostics: asDiagnostics(rec.diagnostics),
  };
}

function fileVersion(client: LSPClient, uri: string): number {
  return client.workspace.getFile(uri)?.version ?? 0;
}

function versionMatches(client: LSPClient, uri: string, version: number | null): boolean {
  if (version == null) return true;
  return fileVersion(client, uri) === version;
}

function laravelVersionOk(client: LSPClient, uri: string, version: number | null): boolean {
  if (version == null) return true;
  const mirror = mirrors.get(uri);
  if (mirror) return mirror.version === version;
  return fileVersion(client, uri) === version;
}

function toSeverity(severity: number | undefined): Diagnostic['severity'] {
  if (severity === 2) return 'warning';
  if (severity === 3) return 'info';
  if (severity === 4) return 'hint';
  return 'error';
}

function notify(client: LSPClient, method: string, params: unknown): void {
  try {
    client.notification(method, params);
  } catch {
    // Connection is already gone.
  }
}

function mapCompletions(
  state: { sliceDoc: (from: number, to: number) => string },
  pos: number,
  result: unknown,
): { from: number; options: Completion[] } | null {
  const items = Array.isArray(result) ? result : (result as { items?: unknown } | null)?.items;
  if (!Array.isArray(items) || items.length === 0) return null;
  const options: Completion[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as {
      label?: unknown;
      detail?: unknown;
      labelDetails?: { description?: unknown };
      insertText?: unknown;
      insertTextFormat?: unknown;
      kind?: unknown;
      textEdit?: { newText?: unknown };
    };
    const label = typeof rec.label === 'string' ? rec.label : '';
    if (!label) continue;
    const text =
      typeof rec.textEdit?.newText === 'string'
        ? rec.textEdit.newText
        : typeof rec.insertText === 'string'
          ? rec.insertText
          : label;
    const option: Completion = {
      label,
      type: typeof rec.kind === 'number' ? COMPLETION_KIND[rec.kind] : undefined,
      detail: completionDetail({
        detail: typeof rec.detail === 'string' ? rec.detail : undefined,
        labelDetails: {
          description: typeof rec.labelDetails?.description === 'string' ? rec.labelDetails.description : undefined,
        },
      }),
    };
    if (rec.insertTextFormat === 2) option.apply = snippet(lspSnippet(text));
    else if (text !== label) option.apply = text;
    options.push(option);
  }
  if (options.length === 0) return null;
  return { from: wordStart(state, pos), options };
}

function wordStart(state: { sliceDoc: (from: number, to: number) => string }, pos: number): number {
  let at = pos;
  while (at > 0 && /[A-Za-z0-9_$]/.test(state.sliceDoc(at - 1, at))) at -= 1;
  return at;
}

function lspSnippet(text: string): string {
  return text.replace(/\\([$}\\])|\$(\d+)/g, (_match, escaped: string | undefined, field: string | undefined) =>
    escaped || `\${${field}}`,
  );
}

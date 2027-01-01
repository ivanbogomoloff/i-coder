import { get } from 'svelte/store';
import { getActiveEditorView } from '../editor/active-view';
import {
  closeFileTab,
  getActiveFilePath,
  openFileTab,
  openFiles,
  openSettingsTab,
  readEditorFile,
  saveEditorFile,
  setOpenFileContent,
  updateFileContent,
  type SettingsSection,
} from '../fs/editor';
import { isRemoteTab } from '../ssh/tab';
import { sshState } from './ssh-driver';
import { createFsFile } from '../fs/clipboard';
import {
  createMemoryProject,
  fsReady,
  fsStore,
  getWorkspace,
  openLocalFolder,
  workspaceBusy,
  workspaceMode,
} from '../fs/store';
import { allowNativeRoot } from '../fs/tauri-workspace';
import { normalizeChatMode } from '../chat-mode';
import { normalizeModelRequest } from '../llm/model-request';
import { loadAutomationPrefs, saveAutomationPrefs, type AutomationPrefs } from '../automation/prefs';
import { currentProjectKey } from '../stores/project-history';
import {
  activeModelId,
  deleteModel,
  models,
  ui,
  upsertModel,
  workspaceName,
} from '../stores/app';
import {
  activeSessionId,
  chatSessions,
  createChatSession,
  readSessionMessages,
  readSessionMode,
  readSessionModel,
  readSessionRequest,
  requestChatSend,
  sessionRunOf,
  switchChatSession,
  writeSessionMode,
  writeSessionModel,
  writeSessionRequest,
} from '../stores/chat-sessions';
import {
  createId,
  defaultProxyUrlFor,
  isProviderId,
  type ChatMode,
  type LlmModel,
} from '../types';
import { clickDom, waitForDom } from './dom-driver';

function asRecord(params: unknown): Record<string, unknown> {
  return params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
}

function str(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  return typeof value === 'string' ? value : '';
}

function num(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function requireProject() {
  if (!get(fsReady) || !getWorkspace()) throw new Error('проект не открыт');
}

function rootPath(): string | null {
  const fs = get(fsStore);
  if (fs && 'rootPath' in fs && typeof fs.rootPath === 'string') return fs.rootPath;
  return null;
}

async function waitUntil(check: () => boolean, timeoutMs: number, message: string) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(message);
}

function editorView(path?: string) {
  const active = getActiveEditorView();
  if (!active) throw new Error('редактор не открыт');
  if (path && active.path !== path) throw new Error(`активен другой файл: ${active.path}`);
  return active;
}

function offsetOf(view: { state: { doc: { line: (n: number) => { from: number; length: number }; lines: number } } }, line?: number, column?: number, fallback?: number) {
  if (typeof fallback === 'number') return fallback;
  if (typeof line !== 'number') return 0;
  const safeLine = Math.max(1, Math.min(line, view.state.doc.lines));
  const info = view.state.doc.line(safeLine);
  const col = Math.max(0, column ?? 0);
  return Math.min(info.from + col, info.from + info.length);
}

export async function getIdeState() {
  const ready = get(fsReady);
  const sessionId = activeSessionId();
  const run = sessionId ? sessionRunOf(sessionId) : null;
  return {
    screen: ready ? 'ide' : 'welcome',
    project: {
      name: get(workspaceName),
      mode: get(workspaceMode),
      ready,
      busy: get(workspaceBusy),
      rootPath: rootPath(),
    },
    ui: {
      leftVisible: get(ui).leftVisible,
      editorVisible: get(ui).editorVisible,
      rightVisible: get(ui).rightVisible,
      terminalVisible: get(ui).terminalVisible,
      activeTab: get(ui).activeTab,
      openTabs: get(ui).openTabs,
    },
    files: get(openFiles).map((file) => ({
      path: file.path,
      dirty: file.dirty,
      encoding: file.encoding,
      eol: file.eol,
      remote: isRemoteTab(file.path),
    })),
    ssh: sshState(),
    chat: sessionId
      ? {
          id: sessionId,
          mode: readSessionMode(sessionId),
          modelId: readSessionModel(sessionId),
          runStatus: run?.status ?? 'idle',
          messages: readSessionMessages(sessionId).length,
        }
      : null,
  };
}

export async function createProject(params: unknown) {
  const p = asRecord(params);
  const kind = str(p, 'kind') || 'memory';
  if (kind === 'local') {
    const path = str(p, 'path');
    if (!path) throw new Error('для локального проекта нужен path');
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('ide_mcp_ensure_dir', { path });
    await allowNativeRoot(path);
    await openLocalFolder(path);
  } else {
    await createMemoryProject({ name: str(p, 'name') || undefined });
  }
  await waitUntil(() => get(fsReady), 20_000, 'проект не открылся');
  return getIdeState();
}

export async function openProject(params: unknown) {
  const path = str(asRecord(params), 'path');
  if (!path) throw new Error('нужен path');
  await allowNativeRoot(path);
  await openLocalFolder(path);
  await waitUntil(() => get(fsReady), 20_000, 'проект не открылся');
  return getIdeState();
}

export function setPanel(params: unknown) {
  const p = asRecord(params);
  const panel = str(p, 'panel');
  const collapsed = p.collapsed === true;
  ui.update((state) => {
    if (panel === 'left') return { ...state, leftVisible: !collapsed };
    if (panel === 'right') return { ...state, rightVisible: !collapsed };
    if (panel === 'center') return { ...state, editorVisible: !collapsed };
    throw new Error('panel: left | center | right');
  });
  return getIdeState();
}

export function settingsOpen(params: unknown) {
  const p = asRecord(params);
  const section = str(p, 'section') as SettingsSection;
  const allowed: SettingsSection[] = ['appearance', 'code', 'models', 'project', 'other'];
  const subsection = str(p, 'subsection') || str(p, 'projectSection');
  openSettingsTab(allowed.includes(section) ? section : 'appearance', subsection || undefined);
  return { ok: true };
}

export function modelsList() {
  return { models: get(models), activeModelId: get(activeModelId) };
}

function modelFromParams(raw: unknown): LlmModel {
  if (!raw || typeof raw !== 'object') throw new Error('нужен model');
  const m = raw as Record<string, unknown>;
  const provider = isProviderId(m.provider) ? m.provider : 'openai';
  return {
    id: typeof m.id === 'string' && m.id ? m.id : createId(),
    name: typeof m.name === 'string' && m.name ? m.name : 'Model',
    provider,
    baseURL: typeof m.baseURL === 'string' ? m.baseURL : '',
    modelId: typeof m.modelId === 'string' ? m.modelId : '',
    apiKey: typeof m.apiKey === 'string' ? m.apiKey : '',
    proxyUrl: typeof m.proxyUrl === 'string' ? m.proxyUrl : defaultProxyUrlFor(provider),
  };
}

export function modelsUpsert(params: unknown) {
  const model = modelFromParams(asRecord(params).model);
  upsertModel(model);
  return modelsList();
}

export function modelsDelete(params: unknown) {
  const id = str(asRecord(params), 'id');
  if (!id) throw new Error('нужен id');
  deleteModel(id);
  return modelsList();
}

export async function automationGet() {
  requireProject();
  const key = currentProjectKey();
  if (!key) throw new Error('нет ключа проекта');
  return loadAutomationPrefs(key);
}

export async function automationSave(params: unknown) {
  requireProject();
  const key = currentProjectKey();
  if (!key) throw new Error('нет ключа проекта');
  const prefs = asRecord(params).prefs as AutomationPrefs;
  if (!prefs || typeof prefs !== 'object') throw new Error('нужен prefs');
  await saveAutomationPrefs(key, prefs);
  return loadAutomationPrefs(key);
}

function splitPath(path: string): { parent: string; name: string } {
  const trimmed = path.replace(/^\/+/, '');
  const index = trimmed.lastIndexOf('/');
  if (index < 0) return { parent: '', name: trimmed };
  return { parent: trimmed.slice(0, index), name: trimmed.slice(index + 1) };
}

export async function fileCreate(params: unknown) {
  requireProject();
  const p = asRecord(params);
  const path = str(p, 'path');
  if (!path) throw new Error('нужен path');
  const { parent, name } = splitPath(path);
  const created = await createFsFile(parent, name);
  const content = str(p, 'content');
  if (content) {
    await openFileTab(created);
    setOpenFileContent(created, content);
    await saveEditorFile(created);
  }
  return { path: created };
}

export async function fileOpen(params: unknown) {
  requireProject();
  const path = str(asRecord(params), 'path');
  if (!path) throw new Error('нужен path');
  await openFileTab(path);
  return { path, active: getActiveFilePath() };
}

export async function fileSave(params: unknown) {
  requireProject();
  const path = str(asRecord(params), 'path') || getActiveFilePath();
  const ok = await saveEditorFile(path);
  return { ok, path };
}

export async function fileRead(params: unknown) {
  requireProject();
  const path = str(asRecord(params), 'path');
  if (!path) throw new Error('нужен path');
  const open = get(openFiles).find((file) => file.path === path);
  if (open) return { path, content: open.content, dirty: open.dirty };
  if (isRemoteTab(path)) {
    const loaded = await readEditorFile(path);
    return { path, content: loaded.content, dirty: false };
  }
  const fs = getWorkspace();
  if (!fs) throw new Error('проект не открыт');
  return { path, content: await fs.readFile(path), dirty: false };
}

export function fileClose(params: unknown) {
  const path = str(asRecord(params), 'path');
  if (!path) throw new Error('нужен path');
  closeFileTab(path);
  return { ok: true };
}

export function editorInsert(params: unknown) {
  const p = asRecord(params);
  const text = str(p, 'text');
  const { view, path } = editorView();
  const from = p.clear === true ? 0 : (num(p, 'from') ?? view.state.selection.main.from);
  const to = p.clear === true ? view.state.doc.length : (num(p, 'to') ?? view.state.selection.main.to);
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
  });
  updateFileContent(path, view.state.doc.toString());
  return { path, content: view.state.doc.toString() };
}

export function editorSelect(params: unknown) {
  const p = asRecord(params);
  const { view } = editorView();
  const from = offsetOf(view, num(p, 'startLine'), num(p, 'startColumn'), num(p, 'from'));
  const to = offsetOf(view, num(p, 'endLine'), num(p, 'endColumn'), num(p, 'to') ?? from);
  view.dispatch({ selection: { anchor: from, head: to } });
  view.focus();
  return editorSelection();
}

export function editorSelection() {
  const { view, path } = editorView();
  const sel = view.state.selection.main;
  return {
    path,
    from: sel.from,
    to: sel.to,
    text: view.state.doc.sliceString(sel.from, sel.to),
  };
}

function menuItems() {
  return [...document.querySelectorAll('[role="menuitem"]')].map((el) => ({
    id: el.getAttribute('data-menu-id') || '',
    label: (el.textContent || '').replace(/\s+/g, ' ').trim(),
  }));
}

export async function editorContextMenu(params: unknown) {
  const p = asRecord(params);
  if (document.querySelector('[role="menu"]')) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await waitForDom({ selector: '[role="menu"]', state: 'hidden', timeoutMs: 1000 }).catch(() => undefined);
  }
  if (num(p, 'from') != null || num(p, 'to') != null || num(p, 'startLine') != null) {
    editorSelect(params);
  }
  await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  const { view } = editorView();
  const pos = view.state.selection.main.head;
  const coords = view.coordsAtPos(pos);
  const target = view.contentDOM;
  const x = coords?.left ?? 8;
  const y = coords?.top ?? 8;
  target.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: x,
      clientY: y,
      button: 2,
    }),
  );
  await waitForDom({ selector: '[role="menu"]', timeoutMs: 3000 });
  const items = menuItems();
  const itemId = str(p, 'itemId');
  const itemLabel = str(p, 'itemLabel');
  if (itemId) {
    await clickDom({ selector: `[data-menu-id="${itemId}"]` });
  } else if (itemLabel) {
    await clickDom({ text: itemLabel });
  }
  return { items, selection: editorSelection() };
}

function sessionIdOf(params: Record<string, unknown>): string {
  const id = str(params, 'sessionId') || activeSessionId();
  if (!id) throw new Error('нет сессии чата');
  return id;
}

export function chatNew() {
  const id = createChatSession();
  switchChatSession(id);
  return { sessionId: id };
}

export function chatSetMode(params: unknown) {
  const p = asRecord(params);
  const id = sessionIdOf(p);
  switchChatSession(id);
  const mode = normalizeChatMode(str(p, 'mode'), readSessionMode(id)) as ChatMode;
  writeSessionMode(id, mode);
  return { sessionId: id, mode: readSessionMode(id) };
}

export function chatSetModel(params: unknown) {
  const p = asRecord(params);
  const id = sessionIdOf(p);
  const modelId = str(p, 'modelId');
  if (!modelId) throw new Error('нужен modelId');
  switchChatSession(id);
  writeSessionModel(id, modelId);
  return { sessionId: id, modelId: readSessionModel(id) };
}

export function chatSetRequest(params: unknown) {
  const p = asRecord(params);
  const id = sessionIdOf(p);
  switchChatSession(id);
  writeSessionRequest(id, normalizeModelRequest(p.request ?? readSessionRequest(id)));
  return { sessionId: id, request: readSessionRequest(id) };
}

export async function chatSend(params: unknown) {
  const p = asRecord(params);
  const id = sessionIdOf(p);
  const text = str(p, 'text');
  if (!text.trim()) throw new Error('нужен text');
  switchChatSession(id);
  requestChatSend(id, text);
  const timeout = num(p, 'timeoutMs') ?? 120_000;
  await waitUntil(() => sessionRunOf(id).status !== 'idle', 5_000, 'сообщение не отправилось').catch(() => undefined);
  await waitUntil(() => sessionRunOf(id).status === 'idle', timeout, 'чат не освободился');
  return { sessionId: id, messages: readSessionMessages(id) };
}

export function chatMessages(params: unknown) {
  const id = sessionIdOf(asRecord(params));
  return { sessionId: id, messages: readSessionMessages(id) };
}

export function chatCopyHistory(params: unknown) {
  const id = sessionIdOf(asRecord(params));
  const messages = readSessionMessages(id);
  if (!messages.length) throw new Error('Нет сообщений');
  return { sessionId: id, text: JSON.stringify(messages, null, 2) };
}

export async function chatWaitIdle(params: unknown) {
  const p = asRecord(params);
  const id = sessionIdOf(p);
  const timeout = num(p, 'timeoutMs') ?? 120_000;
  await waitUntil(() => sessionRunOf(id).status === 'idle', timeout, 'чат не освободился');
  return { sessionId: id, status: sessionRunOf(id).status };
}

export function listChatSessions() {
  return get(chatSessions).map((session) => ({
    id: session.id,
    n: session.n,
    title: session.title,
    mode: session.mode,
    modelId: session.modelId,
  }));
}

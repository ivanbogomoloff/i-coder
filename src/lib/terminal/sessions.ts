/**
 * Desktop terminal sessions: tabs, PTY output backlog and the xterm view. The view stays
 * mounted while the panel is hidden (visibility, not removal). The PTY keeps running;
 * output is kept in a bounded backlog and replayed if the view is attached again.
 */
import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { isDesktop } from '../platform/detect';
import { type TerminalApprovalRequest, addTerminalApproval } from './approvals';
import {
  createTerminalInputGate,
  demoteTerminalInput,
  promoteTerminalInput,
  routeTerminalInput,
  type TerminalInputGate,
} from './input-socket';
import { createUtf8Stream } from './utf8-stream';
import type { TerminalView, TerminalViewHandlers } from './xterm';

export type TerminalKind = 'user' | 'agent' | 'console';

export type TerminalTab = {
  id: string;
  title: string;
  kind: TerminalKind;
  cwd: string;
};

export const terminalTabs = writable<TerminalTab[]>([]);
export const activeTerminalId = writable<string | null>(null);

type Runtime = {
  tab: TerminalTab;
  chunks: Uint8Array[];
  size: number;
  view: TerminalView | null;
  /** Lives only while a view is attached, so a reopened panel replays raw bytes from the start. */
  utf8: ReturnType<typeof createUtf8Stream> | null;
  /** Chunks already fed into the attached view's utf8 stream (from the start of `chunks`). */
  viewWriteOffset: number;
};

/** Bytes of recent output kept for replay when the panel is reopened. */
const BACKLOG_LIMIT = 1_000_000;

const runtimes = new Map<string, Runtime>();
/** How long a keystroke waits for the local socket before falling back to invoke. */
const INPUT_CONNECT_MS = 1500;

type InputLink = {
  gate: TerminalInputGate;
  socket: WebSocket | null;
};

const inputs = new Map<string, InputLink>();
let userTitleCounter = 0;
let eventsReady: Promise<void> | null = null;
let focusWatchReady = false;
/** When false, mounted xterm views are frozen so they cannot fight X11 PRIMARY on Linux. */
let appFocused = true;

/** Drops OS selection held by mounted xterm views (X11 PRIMARY on Linux). */
export function releaseAttachedTerminalSelections(): void {
  for (const runtime of runtimes.values()) runtime.view?.releaseOsSelection();
}

/**
 * While the IDE window is unfocused, xterm must not keep the OS selection and must not
 * redraw on PTY output. WebKit often does not blur the helper textarea on its own.
 */
function setAppFocused(focused: boolean): void {
  if (focused === appFocused) return;
  appFocused = focused;
  if (!focused) {
    releaseAttachedTerminalSelections();
    return;
  }
  for (const runtime of runtimes.values()) {
    flushView(runtime);
    runtime.view?.fit();
  }
}

/**
 * Registers blur/focus/visibility listeners and awaits Tauri `onFocusChanged` so the
 * first unfocus after startup is not missed.
 */
async function watchTerminalFocus(): Promise<void> {
  if (focusWatchReady) return;
  focusWatchReady = true;

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('blur', () => setAppFocused(false));
    window.addEventListener('focus', () => setAppFocused(true));
    // Capture: element blur does not bubble. Ignore focus moves inside the page.
    document.addEventListener(
      'blur',
      () => {
        queueMicrotask(() => {
          if (!document.hasFocus()) setAppFocused(false);
        });
      },
      true,
    );
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) setAppFocused(false);
      else if (document.hasFocus()) setAppFocused(true);
    });
  }

  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      setAppFocused(focused);
    });
  } catch (e) {
    console.warn('terminal focus', e);
  }
}

async function invokeCommand<T = void>(command: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

function pushOutput(runtime: Runtime, bytes: Uint8Array): void {
  runtime.chunks.push(bytes);
  runtime.size += bytes.length;
  while (runtime.size > BACKLOG_LIMIT && runtime.chunks.length > 1) {
    const dropped = runtime.chunks.shift();
    if (dropped) runtime.size -= dropped.length;
    if (runtime.viewWriteOffset > 0) runtime.viewWriteOffset -= 1;
  }
  flushView(runtime);
}

/**
 * Feeds pending backlog chunks into the attached xterm view. Skipped while the IDE
 * window is unfocused so redraw cannot re-claim X11 PRIMARY on Linux.
 */
function flushView(runtime: Runtime): void {
  if (!appFocused || !runtime.view || !runtime.utf8) return;
  while (runtime.viewWriteOffset < runtime.chunks.length) {
    const bytes = runtime.chunks[runtime.viewWriteOffset];
    runtime.viewWriteOffset += 1;
    const text = runtime.utf8.push(bytes);
    if (text) runtime.view.write(text);
  }
}

/** Opens a PTY in `cwd` and adds a tab. Agent sessions accept `run_command` through the Rust gate. */
export async function openTerminal(opts: {
  kind: 'user' | 'agent';
  cwd: string;
  title?: string;
}): Promise<string> {
  if (!isDesktop()) throw new Error(tr('modules.terminal.desktopOnly'));
  const { Channel } = await import('@tauri-apps/api/core');
  const channel = new Channel<ArrayBuffer>();
  // Shell output can arrive before `invoke` returns the id; hold it until the runtime exists.
  const early: Uint8Array[] = [];
  let runtime: Runtime | null = null;
  channel.onmessage = (data) => {
    const bytes = new Uint8Array(data);
    if (runtime) pushOutput(runtime, bytes);
    else early.push(bytes);
  };

  const opened = await invokeCommand<{ id: string; inputUrl?: string }>('terminal_open', {
    cwd: opts.cwd,
    cols: 100,
    rows: 24,
    agent: opts.kind === 'agent',
    onData: channel,
  });
  const id = opened.id;
  connectInput(id, opened.inputUrl ?? '');

  let title = opts.title;
  if (!title) {
    userTitleCounter += 1;
    title = tr('modules.terminal.terminalN', { n: userTitleCounter });
  }
  const tab: TerminalTab = { id, title, kind: opts.kind, cwd: opts.cwd };
  const created: Runtime = { tab, chunks: [], size: 0, view: null, utf8: null, viewWriteOffset: 0 };
  for (const bytes of early) pushOutput(created, bytes);
  runtime = created;
  runtimes.set(id, created);
  terminalTabs.update((tabs) => [...tabs, tab]);
  // Agent PTYs must not steal a tab the user already selected.
  if (opts.kind !== 'agent' || !get(activeTerminalId)) activeTerminalId.set(id);
  return id;
}

function invokeWrite(id: string, data: string): void {
  void invokeCommand('terminal_write', { id, data }).catch((e) => console.warn('terminal_write', e));
}

function flushInvoke(id: string, chunks: string[]): void {
  for (const chunk of chunks) invokeWrite(id, chunk);
}

/** Handshake failed or the socket dropped. Queued bytes go out through invoke, in order. */
function giveUpInput(id: string, link: InputLink, extra: string[] = []): void {
  if (inputs.get(id) !== link || link.gate.mode === 'invoke') {
    flushInvoke(id, extra);
    return;
  }
  const ws = link.socket;
  link.socket = null;
  if (ws) {
    ws.onopen = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      // The socket is already closing.
    }
  }
  flushInvoke(id, [...demoteTerminalInput(link.gate), ...extra]);
}

function connectInput(id: string, inputUrl: string): void {
  const gate = createTerminalInputGate(inputUrl);
  const link: InputLink = { gate, socket: null };
  inputs.set(id, link);
  if (gate.mode === 'invoke') return;

  let ws: WebSocket;
  try {
    ws = new WebSocket(inputUrl);
  } catch (error) {
    console.warn('terminal input', error);
    flushInvoke(id, demoteTerminalInput(gate));
    return;
  }
  link.socket = ws;
  const timer = setTimeout(() => {
    if (inputs.get(id) === link && gate.mode === 'pending') giveUpInput(id, link);
  }, INPUT_CONNECT_MS);
  ws.onopen = () => {
    clearTimeout(timer);
    if (inputs.get(id) !== link || gate.mode !== 'pending') return;
    const queued = promoteTerminalInput(gate);
    for (let index = 0; index < queued.length; index += 1) {
      try {
        ws.send(queued[index]);
      } catch (error) {
        console.warn('terminal input', error);
        giveUpInput(id, link, queued.slice(index));
        return;
      }
    }
  };
  ws.onclose = () => {
    clearTimeout(timer);
    if (inputs.get(id) !== link || gate.mode === 'invoke') return;
    link.socket = null;
    flushInvoke(id, demoteTerminalInput(gate));
  };
}

function dropInput(id: string): void {
  const link = inputs.get(id);
  if (!link) return;
  inputs.delete(id);
  const ws = link.socket;
  link.socket = null;
  if (!ws) return;
  ws.onopen = null;
  ws.onclose = null;
  try {
    ws.close();
  } catch {
    // The socket is already closed.
  }
}

export function writeTerminal(id: string, data: string): void {
  const link = inputs.get(id);
  if (!link) {
    invokeWrite(id, data);
    return;
  }
  const route = routeTerminalInput(link.gate, data);
  if (route === 'queued') return;
  if (route === 'invoke') {
    invokeWrite(id, data);
    return;
  }
  const ws = link.socket;
  if (!ws) {
    giveUpInput(id, link, [data]);
    return;
  }
  try {
    ws.send(data);
  } catch (error) {
    console.warn('terminal input', error);
    giveUpInput(id, link, [data]);
  }
}

function forgetTerminal(id: string): void {
  dropInput(id);
  const runtime = runtimes.get(id);
  if (runtime) {
    runtime.view?.dispose();
    runtime.view = null;
    runtimes.delete(id);
  }
  void import('./console')
    .then((m) => m.forgetConsole(id))
    .catch(() => undefined);
  terminalTabs.update((tabs) => {
    const index = tabs.findIndex((t) => t.id === id);
    if (index < 0) return tabs;
    const next = tabs.filter((t) => t.id !== id);
    activeTerminalId.update((active) => {
      if (active !== id) return active;
      const neighbour = next[Math.min(index, next.length - 1)] ?? null;
      return neighbour ? neighbour.id : null;
    });
    return next;
  });
}

/** Closes a tab and its PTY (or console session). */
export async function closeTerminal(id: string): Promise<void> {
  const tab = get(terminalTabs).find((t) => t.id === id);
  forgetTerminal(id);
  if (tab?.kind === 'console' || !isDesktop()) return;
  await invokeCommand('terminal_close', { id }).catch((e) => console.warn('terminal_close', e));
}

/** Closes every PTY and console, e.g. when the project is closed or switched. */
export async function closeAllTerminals(): Promise<void> {
  for (const tab of get(terminalTabs)) forgetTerminal(tab.id);
  void import('./console')
    .then((m) => m.clearConsoleSessions())
    .catch(() => undefined);
  if (!isDesktop()) return;
  await invokeCommand('terminal_close_all', {}).catch((e) => console.warn('terminal_close_all', e));
}

/** Reflows a mounted view. Hidden or unfocused views ignore the request. */
export function fitTerminal(id: string): void {
  runtimes.get(id)?.view?.fit();
}

/**
 * Mounts the terminal of tab `id` into `el`. Returns a detach function that disposes the xterm view;
 * the PTY itself keeps running.
 */
export function attachTerminal(
  id: string,
  el: HTMLElement,
  menu?: Pick<TerminalViewHandlers, 'onContextMenu'>,
): () => void {
  const runtime = runtimes.get(id);
  if (!runtime) return () => {};
  let active = true;
  let view: TerminalView | null = null;

  void import('./xterm')
    .then(({ createTerminalView }) =>
      createTerminalView(el, {
        onInput: (data) => writeTerminal(id, data),
        onResize: (cols, rows) => {
          void invokeCommand('terminal_resize', { id, cols, rows }).catch(() => undefined);
        },
        onContextMenu: menu?.onContextMenu,
        canFit: () => appFocused,
      }),
    )
    .then((created) => {
      if (!active || runtimes.get(id) !== runtime) {
        created.dispose();
        return;
      }
      view = created;
      runtime.utf8 = createUtf8Stream();
      runtime.viewWriteOffset = 0;
      runtime.view = created;
      flushView(runtime);
    })
    .catch((e) => console.warn('terminal view', e));

  return () => {
    active = false;
    if (view && runtime.view === view) {
      runtime.view = null;
      runtime.utf8 = null;
      runtime.viewWriteOffset = 0;
    }
    view?.dispose();
    view = null;
  };
}

/**
 * Returns the agent session for `cwd`, creating it on first use. Agent commands run in the
 * background: a hidden panel stays hidden, and a tab the user already selected stays selected.
 */
/** Existing agent PTY for this folder. Does not open a terminal. */
export function findAgentTerminalId(cwd: string): string | null {
  const existing = get(terminalTabs).find((t) => t.kind === 'agent' && t.cwd === cwd && runtimes.has(t.id));
  return existing?.id ?? null;
}

export async function ensureAgentTerminal(cwd: string): Promise<string> {
  const existing = findAgentTerminalId(cwd);
  const id = existing ? existing : await openTerminal({ kind: 'agent', cwd, title: tr('modules.terminal.agent') });
  if (!get(activeTerminalId)) activeTerminalId.set(id);
  return id;
}

/**
 * User PTY for automation (and similar): reuse an existing tab with the same title + cwd,
 * otherwise open a new one. Always selects the tab and returns whether it was newly created.
 */
export async function ensureUserTerminal(opts: {
  cwd: string;
  title: string;
}): Promise<{ id: string; created: boolean }> {
  const title = opts.title.trim() || tr('modules.terminal.terminal');
  const existing = get(terminalTabs).find(
    (t) => t.kind === 'user' && t.cwd === opts.cwd && t.title === title && runtimes.has(t.id),
  );
  if (existing) {
    activeTerminalId.set(existing.id);
    return { id: existing.id, created: false };
  }
  const id = await openTerminal({ kind: 'user', cwd: opts.cwd, title });
  return { id, created: true };
}

/** Listens for PTY exit and approval requests once per app run. */
export function initTerminalEvents(): Promise<void> {
  if (!isDesktop()) return Promise.resolve();
  if (!eventsReady) {
    eventsReady = (async () => {
      await watchTerminalFocus();
      const { listen } = await import('@tauri-apps/api/event');
      await listen<{ id: string }>('terminal-exit', (event) => forgetTerminal(event.payload.id));
      await listen<TerminalApprovalRequest>('terminal-approval-request', (event) =>
        addTerminalApproval(event.payload),
      );
    })().catch((e) => {
      eventsReady = null;
      console.warn('terminal events', e);
    });
  }
  return eventsReady;
}

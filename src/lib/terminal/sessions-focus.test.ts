import { describe, expect, it, vi } from 'vitest';

const releaseOsSelection = vi.fn();
const write = vi.fn();
const fit = vi.fn();
let focusHandler: ((event: { payload: boolean }) => void) | null = null;
let openDataChannel: { onmessage: ((data: ArrayBuffer) => void) | null } | null = null;
let documentHidden = false;
const documentListeners = new Map<string, Set<() => void>>();

vi.stubGlobal('document', {
  get hidden() {
    return documentHidden;
  },
  hasFocus: () => !documentHidden,
  addEventListener(type: string, fn: () => void) {
    if (!documentListeners.has(type)) documentListeners.set(type, new Set());
    documentListeners.get(type)!.add(fn);
  },
  dispatchEvent(event: { type: string }) {
    for (const fn of documentListeners.get(event.type) ?? []) fn();
    return true;
  },
});
vi.stubGlobal('window', {
  addEventListener() {},
});

vi.mock('../platform/detect', () => ({ isDesktop: () => true }));
vi.mock('@tauri-apps/api/core', () => {
  let ptyCounter = 0;
  return {
    Channel: class {
      onmessage: ((data: ArrayBuffer) => void) | null = null;
    },
    invoke: vi.fn(async (command: string, args?: { onData?: { onmessage: ((data: ArrayBuffer) => void) | null } }) => {
      if (command === 'terminal_open' && args?.onData) openDataChannel = args.onData;
      return { id: `pty-focus-${++ptyCounter}`, inputUrl: '' };
    }),
  };
});
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onFocusChanged: async (handler: (event: { payload: boolean }) => void) => {
      focusHandler = handler;
      return () => {};
    },
  }),
}));
vi.mock('./xterm', () => ({
  createTerminalView: () => ({
    write,
    fit,
    dispose() {},
    releaseOsSelection,
  }),
}));

import { attachTerminal, fitTerminal, initTerminalEvents, openTerminal } from './sessions';

function sendPty(text: string): void {
  const bytes = new TextEncoder().encode(text);
  openDataChannel?.onmessage?.(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

async function openAttachedTerminal(): Promise<string> {
  const id = await openTerminal({ kind: 'user', cwd: '/proj' });
  attachTerminal(id, {} as HTMLElement);
  await initTerminalEvents();
  await vi.waitFor(() => expect(focusHandler).toEqual(expect.any(Function)));
  // Wait until the async xterm import has attached this view, not a previous one.
  write.mockClear();
  sendPty('ready\n');
  await vi.waitFor(() => expect(write).toHaveBeenCalled());
  write.mockClear();
  releaseOsSelection.mockClear();
  fit.mockClear();
  return id;
}

describe('terminal focus', () => {
  it('releases mounted views when the window loses focus and not when it gains focus', async () => {
    await openAttachedTerminal();

    focusHandler?.({ payload: false });
    expect(releaseOsSelection).toHaveBeenCalled();

    releaseOsSelection.mockClear();
    focusHandler?.({ payload: true });
    expect(releaseOsSelection).not.toHaveBeenCalled();
  });

  it('freezes xterm writes while unfocused and flushes backlog on focus', async () => {
    await openAttachedTerminal();

    focusHandler?.({ payload: false });
    write.mockClear();
    fit.mockClear();
    sendPty('while-blurred\n');
    expect(write).not.toHaveBeenCalled();
    expect(fit).not.toHaveBeenCalled();

    focusHandler?.({ payload: true });
    expect(write).toHaveBeenCalledWith('while-blurred\n');
    expect(fit).toHaveBeenCalled();
  });

  it('fitTerminal reflows the attached view', async () => {
    const id = await openAttachedTerminal();
    fitTerminal(id);
    expect(fit).toHaveBeenCalledOnce();
  });

  it('releases selection when the document becomes hidden', async () => {
    await openAttachedTerminal();

    documentHidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(releaseOsSelection).toHaveBeenCalled();

    documentHidden = false;
    focusHandler?.({ payload: true });
  });
});

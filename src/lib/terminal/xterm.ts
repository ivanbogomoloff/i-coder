/**
 * xterm.js view. This module is loaded through `import()` from `sessions.ts` only on desktop,
 * so the web bundle does not carry xterm.
 */
import { Terminal, type ITerminalAddon, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { CanvasAddon } from '@xterm/addon-canvas';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import { glRendererName, prefersTerminalWebgl, type GlRendererProbe } from './xterm-renderer';

export type TerminalView = {
  write(data: string): void;
  /**
   * Drops the terminal selection and blurs xterm's helper textarea.
   * On Linux that textarea owns the X11 PRIMARY selection; leaving it selected
   * while the IDE window is in the background clears highlights in other terminals.
   * Safe to call more than once.
   */
  releaseOsSelection(): void;
  /** Reflows the viewport. Skipped while the window is unfocused or the host is hidden. */
  fit(): void;
  /** Safe to call more than once. */
  dispose(): void;
};

/** Idle terminals must not redraw on a timer; that fights X11 selection on Linux. */
export const TERMINAL_CURSOR_BLINK = false;

/**
 * xterm.js 6 sends Alt+arrows as CSI `1;3` / Alt+Shift as `1;4`.
 * Left/Right → ESC b / ESC f (readline/zsh emacs word-jump). Ctrl-CSI (`1;5D`/`C`)
 * is unbound on stock macOS zsh and the trailing `D` can be read as Meta-D (kill-word).
 * Up/Down keep the Ctrl (`1;5`) / Ctrl+Shift (`1;6`) forms for vertical navigation.
 */
export function remapAltArrowSequences(data: string): string {
  return data
    .replace(/\x1b\[1;[34]D/g, '\x1bb')
    .replace(/\x1b\[1;[34]C/g, '\x1bf')
    .replace(/\x1b\[1;3([AB])/g, '\x1b[1;5$1')
    .replace(/\x1b\[1;4([AB])/g, '\x1b[1;6$1');
}

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
}

function isLinuxPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Linux/i.test(navigator.platform) || /Linux/i.test(navigator.userAgent);
}

function isWindowsPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Win/i.test(navigator.platform) || /Windows/i.test(navigator.userAgent);
}

/**
 * Right-click menu for the IDE terminal. Stops the event so xterm does not
 * `select()` its helper textarea and take the OS selection.
 */
export function handleTerminalContextMenu(
  event: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number },
  selection: string,
  onContextMenu?: (x: number, y: number, selection: string) => void,
): void {
  event.preventDefault();
  event.stopPropagation();
  onContextMenu?.(event.clientX, event.clientY, selection);
}

export type TerminalCopyKeyEvent = {
  type: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  code: string;
  preventDefault(): void;
};

/**
 * Copies the terminal selection on Ctrl+Shift+C, and on macOS also on Cmd+C when
 * something is selected. Returns false when the event is consumed. Plain Ctrl+C
 * stays with the shell (SIGINT).
 */
export function handleTerminalCopyKey(
  event: TerminalCopyKeyEvent,
  selection: string,
  mac: boolean,
  copy: (text: string) => void,
): boolean {
  if (event.type !== 'keydown' || event.altKey || event.code !== 'KeyC') return true;
  const chord =
    (event.ctrlKey && event.shiftKey && !event.metaKey) ||
    (mac && event.metaKey && !event.ctrlKey && !event.shiftKey);
  if (!chord || !selection) return true;
  event.preventDefault();
  copy(selection);
  return false;
}

/** Clears the hidden textarea xterm uses to publish the OS selection. */
export function clearTerminalHelperSelection(textarea: {
  value: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  setSelectionRange(start: number, end: number): void;
  blur(): void;
} | null): void {
  if (!textarea) return;
  const start = textarea.selectionStart ?? 0;
  const end = textarea.selectionEnd ?? 0;
  // WebKitGTK treats setSelectionRange as a selection change even on an empty field.
  if (textarea.value.length > 0 || start !== end) {
    textarea.value = '';
    textarea.setSelectionRange(0, 0);
  }
  textarea.blur();
}

/**
 * xterm.js 6 on Linux calls `textarea.select()` for every mouse selection, which
 * takes the X11 PRIMARY selection away from other terminals. The helper keeps
 * IME input; only the OS-selection publish is removed.
 */
export function disableTerminalHelperSelect(textarea: { select(): void } | null): void {
  if (!textarea) return;
  textarea.select = () => {};
}

/** Applies {@link disableTerminalHelperSelect} only on Linux. */
export function protectTerminalHelperTextarea(
  textarea: { select(): void } | null,
  linux: boolean,
): void {
  if (!linux) return;
  disableTerminalHelperSelect(textarea);
}

/** Fit is useless (and can republish a selection) while the host cannot be measured. */
export function shouldFitTerminal(
  host: { clientWidth: number; clientHeight: number },
  opts: { allowed: boolean; visibility: string },
): boolean {
  if (!opts.allowed) return false;
  if (host.clientWidth <= 0 || host.clientHeight <= 0) return false;
  if (opts.visibility === 'hidden') return false;
  return true;
}

type TerminalWebglAddon = ITerminalAddon & {
  onContextLoss(handler: () => void): void;
};

/**
 * Loads the WebGL renderer. A context loss calls `onLost` once (the view switches to canvas).
 * A failure to start does not: the caller picks the next renderer.
 */
export function attachTerminalWebgl(
  term: { loadAddon(addon: ITerminalAddon): void },
  addon: TerminalWebglAddon,
  onLost?: () => void,
): { dispose(): void } | null {
  let dropped = false;
  const release = () => {
    if (dropped) return;
    dropped = true;
    try {
      addon.dispose();
    } catch {
      // The renderer is already gone after a context loss.
    }
  };
  const drop = () => {
    if (dropped) return;
    release();
    onLost?.();
  };
  try {
    addon.onContextLoss(drop);
    term.loadAddon(addon);
  } catch (error) {
    console.warn('terminal webgl', error);
    release();
    return null;
  }
  return { dispose: drop };
}

export type TerminalRendererName = 'webgl' | 'canvas' | 'dom';

/**
 * xterm 6 dropped addon-canvas. 0.7.0 is the last release (peer xterm 5) and still
 * attaches through `_core._renderService`. A throw leaves the DOM renderer in place.
 */
function attachTerminalCanvas(term: { loadAddon(addon: ITerminalAddon): void }): { dispose(): void } | null {
  try {
    const addon = new CanvasAddon();
    term.loadAddon(addon);
    return addon;
  } catch (error) {
    console.warn('terminal canvas', error);
    return null;
  }
}

function probeGlRenderer(): string | null {
  if (typeof document === 'undefined') return null;
  let canvas: HTMLCanvasElement;
  try {
    canvas = document.createElement('canvas');
  } catch {
    return null;
  }
  const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
  if (!gl) return null;
  const probe: GlRendererProbe = {
    getExtension: (name) => gl.getExtension(name) as { UNMASKED_RENDERER_WEBGL: number } | null,
    getParameter: (pname) => gl.getParameter(pname),
  };
  try {
    return glRendererName(probe);
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

export type TerminalViewHandlers = {
  onInput(data: string): void;
  onResize(cols: number, rows: number): void;
  /** Right click inside the terminal. `selection` is the current xterm selection, possibly empty. */
  onContextMenu?(x: number, y: number, selection: string): void;
  /** When this returns false, resize-driven fit is skipped (window in the background). */
  canFit?: () => boolean;
};

/**
 * Colors come from the app theme (`--fg`, `--bg-panel`, see `app.css`). xterm needs explicit
 * values: without them its default foreground is white, which is invisible on a light theme.
 */
function themeFromApp(): Required<Pick<ITheme, 'background' | 'foreground' | 'cursor' | 'selectionBackground'>> {
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  const background = read('--bg-panel', read('--bg', '#ffffff'));
  const foreground = read('--fg', '#1f2328');
  return {
    background,
    foreground,
    cursor: foreground,
    selectionBackground: read('--accent-soft', 'rgba(127, 127, 127, 0.35)'),
  };
}

function copyTerminalSelection(text: string): void {
  void navigator.clipboard.writeText(text).catch((error) => console.warn('terminal copy', error));
}

export function createTerminalView(el: HTMLElement, handlers: TerminalViewHandlers): TerminalView {
  const term = new Terminal({
    cursorBlink: TERMINAL_CURSOR_BLINK,
    fontSize: 13,
    fontFamily: '"Cascadia Code", "Fira Code", Menlo, Consolas, "DejaVu Sans Mono", monospace',
    scrollback: 5000,
    theme: themeFromApp(),
    // Option as Meta: Alt+letter sequences work; no macOS dead-key composition in the terminal.
    macOptionIsMeta: isMacPlatform(),
    rightClickSelectsWord: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  const helper = el.querySelector('textarea.xterm-helper-textarea');
  if (helper instanceof HTMLTextAreaElement) protectTerminalHelperTextarea(helper, isLinuxPlatform());

  let disposed = false;
  let renderer: { dispose(): void } | null = null;
  let mode: TerminalRendererName = 'dom';
  const useCanvas = () => {
    const canvas = attachTerminalCanvas(term);
    if (!canvas) {
      mode = 'dom';
      renderer = null;
      return;
    }
    mode = 'canvas';
    renderer = canvas;
  };
  // Linux/WebKitGTK: stock DOM renderer. WebGL there lags keystroke paint.
  if (!isLinuxPlatform()) {
    if (prefersTerminalWebgl(probeGlRenderer())) {
      let lost = false;
      const onLost = () => {
        if (disposed || lost) return;
        lost = true;
        useCanvas();
        console.info('terminal renderer', mode);
      };
      try {
        const attached = attachTerminalWebgl(term, new WebglAddon(), onLost);
        if (!lost && attached) {
          renderer = attached;
          mode = 'webgl';
        } else if (!lost) {
          useCanvas();
        }
      } catch (error) {
        console.warn('terminal webgl', error);
        if (!lost) useCanvas();
      }
    } else {
      useCanvas();
    }
  }
  console.info('terminal renderer', mode);

  const inputSub = term.onData((data) =>
    handlers.onInput(isWindowsPlatform() ? data : remapAltArrowSequences(data)),
  );
  const resizeSub = term.onResize(({ cols, rows }) => handlers.onResize(cols, rows));
  term.attachCustomKeyEventHandler((event) =>
    handleTerminalCopyKey(event, term.getSelection(), isMacPlatform(), copyTerminalSelection),
  );

  const safeFit = () => {
    if (disposed) return;
    const visibility = getComputedStyle(el).visibility;
    if (!shouldFitTerminal(el, { allowed: handlers.canFit?.() !== false, visibility })) return;
    try {
      fit.fit();
    } catch {
      // Container is hidden or has no size yet.
    }
  };
  const observer = new ResizeObserver(() => safeFit());
  observer.observe(el);
  safeFit();

  // Theme switches only change the attribute on <html>; keep the terminal colors in sync.
  const themeObserver = new MutationObserver(() => {
    if (!disposed) term.options.theme = themeFromApp();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ide-theme'] });

  // Capture phase: the global handler in main.ts skips textarea targets, and xterm's
  // helper textarea would otherwise show the native menu. stopPropagation keeps
  // xterm's own right-click handler from calling textarea.select(), which would
  // claim the OS selection (X11 PRIMARY on Linux).
  const onContextMenu = (event: MouseEvent) => {
    handleTerminalContextMenu(event, term.getSelection(), handlers.onContextMenu);
  };
  el.addEventListener('contextmenu', onContextMenu, { capture: true });

  const releaseOsSelection = () => {
    if (disposed) return;
    term.clearSelection();
    term.blur();
    const textarea = el.querySelector('textarea.xterm-helper-textarea');
    if (textarea instanceof HTMLTextAreaElement) clearTerminalHelperSelection(textarea);
  };

  return {
    write: (data) => {
      if (!disposed) term.write(data);
    },
    releaseOsSelection,
    fit: () => safeFit(),
    dispose: () => {
      if (disposed) return;
      releaseOsSelection();
      disposed = true;
      renderer?.dispose();
      renderer = null;
      observer.disconnect();
      themeObserver.disconnect();
      el.removeEventListener('contextmenu', onContextMenu, { capture: true });
      inputSub.dispose();
      resizeSub.dispose();
      term.dispose();
    },
  };
}

import { describe, expect, it, vi } from 'vitest';

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));
vi.mock('@xterm/addon-canvas', () => ({ CanvasAddon: class {} }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import {
  TERMINAL_CURSOR_BLINK,
  attachTerminalWebgl,
  clearTerminalHelperSelection,
  handleTerminalContextMenu,
  protectTerminalHelperTextarea,
  shouldFitTerminal,
} from './xterm';

describe('terminal OS selection', () => {
  it('does not blink the cursor', () => {
    expect(TERMINAL_CURSOR_BLINK).toBe(false);
  });

  it('clears the helper textarea that owns the OS selection', () => {
    const textarea = {
      value: 'selected',
      selectionStart: 0,
      selectionEnd: 8,
      setSelectionRange: vi.fn(),
      blur: vi.fn(),
    };
    clearTerminalHelperSelection(textarea);
    expect(textarea.value).toBe('');
    expect(textarea.setSelectionRange).toHaveBeenCalledWith(0, 0);
    expect(textarea.blur).toHaveBeenCalledOnce();
  });

  it('does not touch an empty helper textarea range', () => {
    const textarea = {
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      setSelectionRange: vi.fn(),
      blur: vi.fn(),
    };
    clearTerminalHelperSelection(textarea);
    expect(textarea.setSelectionRange).not.toHaveBeenCalled();
    expect(textarea.blur).toHaveBeenCalledOnce();
  });

  it('blocks helper textarea.select only on Linux', () => {
    const published: string[] = [];
    const linux = {
      select: () => {
        published.push('linux');
      },
    };
    protectTerminalHelperTextarea(linux, true);
    linux.select();
    const other = {
      select: () => {
        published.push('other');
      },
    };
    protectTerminalHelperTextarea(other, false);
    other.select();
    protectTerminalHelperTextarea(other, true);
    other.select();
    expect(published).toEqual(['other']);
  });

  it('skips fit while unfocused, hidden, or zero-sized', () => {
    const host = { clientWidth: 80, clientHeight: 24 };
    expect(shouldFitTerminal(host, { allowed: true, visibility: 'visible' })).toBe(true);
    expect(shouldFitTerminal(host, { allowed: false, visibility: 'visible' })).toBe(false);
    expect(shouldFitTerminal(host, { allowed: true, visibility: 'hidden' })).toBe(false);
    expect(shouldFitTerminal({ clientWidth: 0, clientHeight: 24 }, { allowed: true, visibility: 'visible' })).toBe(
      false,
    );
  });

  it('falls back when the WebGL addon cannot start', () => {
    const addon = { activate: () => {}, dispose: vi.fn(), onContextLoss: vi.fn() };
    const term = {
      loadAddon: vi.fn(() => {
        throw new Error('no webgl');
      }),
    };
    expect(attachTerminalWebgl(term, addon)).toBeNull();
    expect(addon.dispose).toHaveBeenCalledOnce();
  });

  it('drops the WebGL renderer once on context loss', () => {
    const losses: Array<() => void> = [];
    const addon = {
      activate: () => {},
      dispose: vi.fn(),
      onContextLoss: (handler: () => void) => {
        losses.push(handler);
      },
    };
    const term = { loadAddon: vi.fn() };
    const handle = attachTerminalWebgl(term, addon);
    expect(term.loadAddon).toHaveBeenCalledWith(addon);
    losses[0]?.();
    losses[0]?.();
    handle?.dispose();
    expect(addon.dispose).toHaveBeenCalledOnce();
  });

  it('ignores a missing helper textarea', () => {
    expect(() => clearTerminalHelperSelection(null)).not.toThrow();
  });

  it('stops the context menu before xterm can claim the OS selection', () => {
    const event = {
      clientX: 4,
      clientY: 8,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    const onContextMenu = vi.fn();
    handleTerminalContextMenu(event, 'line', onContextMenu);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(onContextMenu).toHaveBeenCalledWith(4, 8, 'line');
  });
});

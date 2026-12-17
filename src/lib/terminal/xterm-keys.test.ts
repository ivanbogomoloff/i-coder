import { describe, expect, it, vi } from 'vitest';

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));
vi.mock('@xterm/addon-canvas', () => ({ CanvasAddon: class {} }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import { handleTerminalCopyKey, remapAltArrowSequences, type TerminalCopyKeyEvent } from './xterm';

describe('remapAltArrowSequences', () => {
  it('maps Alt+Left/Right to ESC b / ESC f for word-jump', () => {
    expect(remapAltArrowSequences('\x1b[1;3D')).toBe('\x1bb');
    expect(remapAltArrowSequences('\x1b[1;3C')).toBe('\x1bf');
  });

  it('maps Alt+Shift+Left/Right to ESC b / ESC f', () => {
    expect(remapAltArrowSequences('\x1b[1;4D')).toBe('\x1bb');
    expect(remapAltArrowSequences('\x1b[1;4C')).toBe('\x1bf');
  });

  it('maps Alt+Up/Down to Ctrl+Up/Down', () => {
    expect(remapAltArrowSequences('\x1b[1;3A')).toBe('\x1b[1;5A');
    expect(remapAltArrowSequences('\x1b[1;3B')).toBe('\x1b[1;5B');
  });

  it('maps Alt+Shift+Up/Down to Ctrl+Shift+Up/Down', () => {
    expect(remapAltArrowSequences('\x1b[1;4A')).toBe('\x1b[1;6A');
    expect(remapAltArrowSequences('\x1b[1;4B')).toBe('\x1b[1;6B');
  });

  it('rewrites a burst of Alt+arrows without touching other input', () => {
    expect(remapAltArrowSequences('\x1b[1;3C\x1b[1;3D\x1b[1;3D\x1b[1;3C')).toBe(
      '\x1bf\x1bb\x1bb\x1bf',
    );
  });

  function key(partial: Partial<TerminalCopyKeyEvent>): TerminalCopyKeyEvent {
    return {
      type: 'keydown',
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      code: 'KeyC',
      preventDefault: vi.fn(),
      ...partial,
    };
  }

  it('copies the selection on Ctrl+Shift+C and leaves plain Ctrl+C to the shell', () => {
    const copy = vi.fn();
    const copyEvent = key({ ctrlKey: true, shiftKey: true });
    expect(handleTerminalCopyKey(copyEvent, 'line', false, copy)).toBe(false);
    expect(copy).toHaveBeenCalledWith('line');
    expect(copyEvent.preventDefault).toHaveBeenCalledOnce();

    copy.mockClear();
    const interrupt = key({ ctrlKey: true });
    expect(handleTerminalCopyKey(interrupt, 'line', false, copy)).toBe(true);
    expect(copy).not.toHaveBeenCalled();
    expect(interrupt.preventDefault).not.toHaveBeenCalled();
  });

  it('does not copy Ctrl+Shift+C when nothing is selected', () => {
    const copy = vi.fn();
    const event = key({ ctrlKey: true, shiftKey: true });
    expect(handleTerminalCopyKey(event, '', false, copy)).toBe(true);
    expect(copy).not.toHaveBeenCalled();
  });

  it('copies Cmd+C on macOS only when the terminal has a selection', () => {
    const copy = vi.fn();
    const selected = key({ metaKey: true });
    expect(handleTerminalCopyKey(selected, 'line', true, copy)).toBe(false);
    expect(copy).toHaveBeenCalledWith('line');

    copy.mockClear();
    expect(handleTerminalCopyKey(key({ metaKey: true }), '', true, copy)).toBe(true);
    expect(handleTerminalCopyKey(key({ metaKey: true }), 'line', false, copy)).toBe(true);
    expect(copy).not.toHaveBeenCalled();
  });

  it('leaves plain and Ctrl arrow sequences unchanged', () => {
    expect(remapAltArrowSequences('\x1b[D')).toBe('\x1b[D');
    expect(remapAltArrowSequences('\x1b[C')).toBe('\x1b[C');
    expect(remapAltArrowSequences('\x1b[1;5C')).toBe('\x1b[1;5C');
    expect(remapAltArrowSequences('\x1b[1;5D')).toBe('\x1b[1;5D');
    expect(remapAltArrowSequences('hello')).toBe('hello');
  });
});

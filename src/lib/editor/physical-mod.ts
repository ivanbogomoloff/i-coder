import { Prec, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type Command } from '@codemirror/view';

export type PhysicalModKey = 'KeyF' | 'KeyG';

export type PhysicalModHit = {
  key: PhysicalModKey;
  shift: boolean;
};

/** Unshifted Latin / US key names for shortcut matching. */
const CODE_TO_LATIN: Record<string, string> = {
  Slash: '/',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Minus: '-',
  Equal: '=',
  Comma: ',',
  Period: '.',
  Quote: "'",
  Semicolon: ';',
  Backquote: '`',
};

const LATIN_TO_CODE: Record<string, string> = {
  '/': 'Slash',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  '-': 'Minus',
  '=': 'Equal',
  ',': 'Comma',
  '.': 'Period',
  "'": 'Quote',
  ';': 'Semicolon',
  '`': 'Backquote',
};

/**
 * Physical key id (`KeyS`, `Slash`, …). Prefers `event.code`.
 * When `code` is empty, a Latin letter or US punctuation maps back to that
 * code, and Russian ЙЦУКЕН `а` / `п` stand in for F / G.
 */
export function physicalCode(event: Pick<KeyboardEvent, 'code' | 'key'>): string {
  if (event.code) return event.code;
  const raw = event.key;
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (lower.length === 1 && lower >= 'a' && lower <= 'z') return `Key${lower.toUpperCase()}`;
  if (lower === 'а') return 'KeyF';
  if (lower === 'п') return 'KeyG';
  if (raw.length === 1 && raw >= '0' && raw <= '9') return `Digit${raw}`;
  return LATIN_TO_CODE[raw] ?? '';
}

export function matchesPhysical(event: Pick<KeyboardEvent, 'code' | 'key'>, code: string): boolean {
  return physicalCode(event) === code;
}

/** Latin / US character for a physical `event.code`, independent of layout. */
export function latinKeyFromCode(code: string): string | null {
  if (code.startsWith('Key') && code.length === 4) {
    const letter = code.charAt(3);
    if (letter >= 'A' && letter <= 'Z') return letter.toLowerCase();
  }
  if (code.startsWith('Digit') && code.length === 6) {
    const digit = code.charAt(5);
    if (digit >= '0' && digit <= '9') return digit;
  }
  if (code.startsWith('Numpad') && code.length === 7) {
    const digit = code.charAt(6);
    if (digit >= '0' && digit <= '9') return digit;
  }
  return CODE_TO_LATIN[code] ?? null;
}

function keysMatchLatin(eventKey: string, latin: string): boolean {
  if (eventKey === latin) return true;
  return latin.length === 1 && latin >= 'a' && latin <= 'z' && eventKey.toLowerCase() === latin;
}

/** True when `event.key` is already the Latin / US character for this physical key. */
export function eventKeyMatchesLatin(event: Pick<KeyboardEvent, 'code' | 'key'>): boolean {
  const latin = latinKeyFromCode(physicalCode(event));
  if (!latin) return true;
  return keysMatchLatin(event.key, latin);
}

/**
 * Ctrl or Cmd, not both, and not Alt.
 * `KeyF` / `KeyG` come from `event.code`, so the shortcut follows the physical key.
 * When `code` is empty, Russian ЙЦУКЕН letters а and п stand in for F and G.
 */
export function physicalMod(event: KeyboardEvent): PhysicalModHit | null {
  if (event.repeat || event.altKey || event.isComposing) return null;
  if (!(event.metaKey || event.ctrlKey) || (event.metaKey && event.ctrlKey)) return null;
  const shift = event.shiftKey;
  if (event.code === 'KeyF' || event.code === 'KeyG') return { key: event.code, shift };
  if (event.code) return null;
  const key = event.key.toLowerCase();
  if (key === 'а') return { key: 'KeyF', shift };
  if (key === 'п') return { key: 'KeyG', shift };
  return null;
}

/** Runs before CodeMirror keymaps, including the search panel, which matches `event.key`. */
export function physicalModHandlers(handlers: {
  onKeyF?: Command;
  onKeyG?: Command;
  onShiftKeyG?: Command;
}): Extension {
  return Prec.highest(
    ViewPlugin.define((view) => {
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented) return;
        const hit = physicalMod(event);
        if (!hit) return;
        const run =
          hit.key === 'KeyF' ? (hit.shift ? undefined : handlers.onKeyF) : hit.shift ? handlers.onShiftKeyG : handlers.onKeyG;
        if (!run) return;
        event.preventDefault();
        event.stopPropagation();
        run(view);
      };
      view.dom.addEventListener('keydown', onKeyDown, true);
      return {
        destroy() {
          view.dom.removeEventListener('keydown', onKeyDown, true);
        },
      };
    }),
  );
}

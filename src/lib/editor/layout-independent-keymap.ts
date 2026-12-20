import { Prec, type Extension } from '@codemirror/state';
import { EditorView, runScopeHandlers, ViewPlugin } from '@codemirror/view';
import { eventKeyMatchesLatin, latinKeyFromCode, physicalCode } from './physical-mod';

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
}

function isWindowsPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Win/.test(navigator.platform);
}

/** Same modifier filter CodeMirror uses before its keyCode layout fallback. */
export function shouldRemapLayoutKey(event: KeyboardEvent): boolean {
  if (event.isComposing) return false;
  if (!(event.altKey || event.metaKey || event.ctrlKey)) return false;
  if (isWindowsPlatform() && event.ctrlKey && event.altKey) return false;
  if (isMacPlatform() && event.altKey && !(event.ctrlKey || event.metaKey)) return false;
  return true;
}

function withLatinKey(event: KeyboardEvent, latin: string): KeyboardEvent {
  return new Proxy(event, {
    get(target, prop) {
      if (prop === 'key') return latin;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

function searchPanelTarget(event: KeyboardEvent): boolean {
  return event.target instanceof Element && !!event.target.closest('.cm-panel, .cm-find');
}

/**
 * CodeMirror keymaps match `event.key`. When a modifier is held and the layout
 * produces a different character, replay the same shortcut with the Latin key
 * that belongs to `event.code`.
 */
export function layoutIndependentKeymap(): Extension {
  return Prec.highest(
    ViewPlugin.define((view) => {
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented) return;
        if (!shouldRemapLayoutKey(event)) return;
        if (eventKeyMatchesLatin(event)) return;
        const latin = latinKeyFromCode(physicalCode(event));
        if (!latin) return;
        const remapped = withLatinKey(event, latin);
        const handled = searchPanelTarget(event)
          ? runScopeHandlers(view, remapped, 'search-panel') || runScopeHandlers(view, remapped, 'editor')
          : runScopeHandlers(view, remapped, 'editor');
        if (!handled) return;
        event.preventDefault();
        event.stopPropagation();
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

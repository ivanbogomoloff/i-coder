import { redo, undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { isDesktop } from '../platform/detect';

export type EditAction = 'undo' | 'redo';

/**
 * Поле, чей undo ведёт браузер: input, textarea и contenteditable вне CodeMirror.
 * Поиск в редакторе — input внутри `.cm-editor`, его нельзя отдавать истории документа.
 */
export function isPlainEditField(el: Element): boolean {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return true;
  if (!(el instanceof HTMLElement) || !el.isContentEditable) return false;
  return !el.closest('.cm-content');
}

/** ⌘Z из меню macOS: документ CodeMirror или нативная история поля в фокусе. */
export function applyFocusedEdit(action: EditAction): void {
  const active = document.activeElement;
  if (active instanceof Element && isPlainEditField(active)) {
    document.execCommand(action);
    return;
  }
  const view = active instanceof Node ? EditorView.findFromDOM(active) : null;
  if (view) {
    if (action === 'undo') undo(view);
    else redo(view);
    return;
  }
  document.execCommand(action);
}

/** Слушает пункты Edit → Undo/Redo. На вебе меню нет, подписка не нужна. */
export function attachDesktopEditMenu(): () => void {
  if (!isDesktop()) return () => {};
  let stop: (() => void) | null = null;
  let cancelled = false;
  void import('@tauri-apps/api/event')
    .then(async ({ listen }) => {
      const stopUndo = await listen('edit-undo', () => applyFocusedEdit('undo'));
      const stopRedo = await listen('edit-redo', () => applyFocusedEdit('redo'));
      if (cancelled) {
        stopUndo();
        stopRedo();
        return;
      }
      stop = () => {
        stopUndo();
        stopRedo();
      };
    })
    .catch((err) => console.warn('edit menu', err));
  return () => {
    cancelled = true;
    stop?.();
    stop = null;
  };
}

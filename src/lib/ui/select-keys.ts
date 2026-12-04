/** Keys Melt Select still needs while the menu is closed. */
const ALLOW_WHEN_CLOSED = new Set([
  'ArrowDown',
  'ArrowUp',
  'Enter',
  ' ',
  'Escape',
  'Tab',
  'Home',
  'End',
  'PageDown',
  'PageUp',
]);

/**
 * Melt listbox opens the menu on any non-special key while closed (typeahead).
 * Call from capture-phase keydown on the trigger: blocks printable letters so
 * typing in settings does not pop the dropdown with a focus ring.
 */
export function ignoreSelectTypeaheadWhenClosed(
  e: KeyboardEvent,
  isOpen: boolean,
): void {
  if (isOpen) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (ALLOW_WHEN_CLOSED.has(e.key)) return;
  // Printable character (incl. letters like "a") or unclassified single key.
  if (e.key.length === 1) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}

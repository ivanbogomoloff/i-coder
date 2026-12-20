/**
 * Moves a `popover="manual"` node into the top layer.
 * Linux WebKitGTK paints scrollbars above any z-index; the top layer is after them.
 * Call after a portal onto `document.body` (Melt or `portal`) so overflow/contain
 * ancestors cannot clip the node. With WEBKIT_DISABLE_DMABUF_RENDERER, native GTK
 * overlay scrollbars can still paint above the top layer; CSS `::-webkit-scrollbar`
 * keeps the bar in page order so menus cover it.
 */
export function topLayer(node: HTMLElement): { destroy: () => void } | void {
  if (typeof node.showPopover !== 'function') return;
  try {
    node.showPopover();
  } catch {
    return;
  }
  return {
    destroy() {
      if (!node.isConnected || !node.matches(':popover-open')) return;
      try {
        node.hidePopover();
      } catch {
        /* already closed */
      }
    },
  };
}

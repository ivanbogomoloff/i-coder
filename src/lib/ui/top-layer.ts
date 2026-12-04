/**
 * Moves a `popover="manual"` node into the top layer.
 * Linux WebKitGTK paints scrollbars above any z-index; the top layer is after them.
 * Call after Melt's portal action so the node is already on `document.body`.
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

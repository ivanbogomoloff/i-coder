/**
 * Moves a node onto `document.body` so overflow/contain ancestors cannot clip it.
 * Call before `topLayer`: the popover must already be on the body.
 */
export function portal(node: HTMLElement): { destroy: () => void } {
  document.body.appendChild(node);
  return {
    destroy() {
      node.remove();
    },
  };
}

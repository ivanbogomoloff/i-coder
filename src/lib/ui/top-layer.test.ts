/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from 'vitest';
import { topLayer } from './top-layer';

function popoverNode(open = false): HTMLElement {
  const node = document.createElement('div');
  node.popover = 'manual';
  let shown = open;
  node.showPopover = vi.fn(() => {
    shown = true;
  });
  node.hidePopover = vi.fn(() => {
    shown = false;
  });
  node.matches = vi.fn((selector: string) => selector === ':popover-open' && shown);
  document.body.appendChild(node);
  return node;
}

describe('topLayer', () => {
  it('shows the popover and hides it on destroy', () => {
    const node = popoverNode();
    const handle = topLayer(node);
    expect(node.showPopover).toHaveBeenCalledOnce();

    handle?.destroy();
    expect(node.hidePopover).toHaveBeenCalledOnce();
  });

  it('does nothing when the Popover API is missing', () => {
    const node = document.createElement('div');
    Object.defineProperty(node, 'showPopover', { value: undefined });
    expect(topLayer(node)).toBeUndefined();
  });

  it('skips hide when showPopover fails', () => {
    const node = popoverNode();
    node.showPopover = vi.fn(() => {
      throw new DOMException('not supported', 'NotSupportedError');
    });
    expect(topLayer(node)).toBeUndefined();
    expect(node.hidePopover).not.toHaveBeenCalled();
  });
});

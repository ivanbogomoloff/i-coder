/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it } from 'vitest';
import { portal } from './portal';

describe('portal', () => {
  it('moves the node onto document.body and removes it on destroy', () => {
    const host = document.createElement('div');
    const node = document.createElement('div');
    host.appendChild(node);
    document.body.appendChild(host);

    const handle = portal(node);
    expect(node.parentElement).toBe(document.body);
    expect(host.contains(node)).toBe(false);

    handle.destroy();
    expect(node.isConnected).toBe(false);

    host.remove();
  });
});

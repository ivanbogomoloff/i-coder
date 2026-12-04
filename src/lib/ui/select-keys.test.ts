import { describe, expect, it, vi } from 'vitest';
import { ignoreSelectTypeaheadWhenClosed } from './select-keys';

function keyEvent(key: string, extras: Partial<KeyboardEvent> = {}): KeyboardEvent {
  const e = {
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...extras,
  } as unknown as KeyboardEvent;
  return e;
}

describe('ignoreSelectTypeaheadWhenClosed', () => {
  it('blocks printable keys when closed', () => {
    const e = keyEvent('a');
    ignoreSelectTypeaheadWhenClosed(e, false);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(e.stopImmediatePropagation).toHaveBeenCalled();
  });

  it('allows arrows and enter when closed', () => {
    for (const key of ['ArrowDown', 'Enter', ' ', 'Tab', 'Escape']) {
      const e = keyEvent(key);
      ignoreSelectTypeaheadWhenClosed(e, false);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
  });

  it('does nothing when open', () => {
    const e = keyEvent('a');
    ignoreSelectTypeaheadWhenClosed(e, true);
    expect(e.preventDefault).not.toHaveBeenCalled();
  });
});

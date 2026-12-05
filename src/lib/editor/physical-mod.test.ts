import { describe, expect, it } from 'vitest';
import { physicalMod } from './physical-mod';

function press(partial: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    repeat: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    isComposing: false,
    code: '',
    key: '',
    ...partial,
  } as KeyboardEvent;
}

describe('physicalMod', () => {
  it('matches the physical F and G keys on a Latin layout', () => {
    expect(physicalMod(press({ ctrlKey: true, code: 'KeyF', key: 'f' }))).toEqual({ key: 'KeyF', shift: false });
    expect(physicalMod(press({ metaKey: true, code: 'KeyG', key: 'g' }))).toEqual({ key: 'KeyG', shift: false });
  });

  it('matches the same physical keys on a Russian layout', () => {
    expect(physicalMod(press({ ctrlKey: true, code: 'KeyF', key: 'а' }))).toEqual({ key: 'KeyF', shift: false });
    expect(physicalMod(press({ ctrlKey: true, code: 'KeyG', key: 'п', shiftKey: true }))).toEqual({
      key: 'KeyG',
      shift: true,
    });
  });

  it('accepts а and п only when code is empty', () => {
    expect(physicalMod(press({ ctrlKey: true, code: '', key: 'А' }))).toEqual({ key: 'KeyF', shift: false });
    expect(physicalMod(press({ ctrlKey: true, code: '', key: 'П' }))).toEqual({ key: 'KeyG', shift: false });
    expect(physicalMod(press({ ctrlKey: true, code: '', key: 'f' }))).toBeNull();
    expect(physicalMod(press({ ctrlKey: true, code: '', key: 'g' }))).toBeNull();
  });

  it('ignores a different key, Alt, repeat, composing, and both modifiers', () => {
    expect(physicalMod(press({ ctrlKey: true, code: 'KeyA', key: 'a' }))).toBeNull();
    expect(physicalMod(press({ ctrlKey: true, altKey: true, code: 'KeyF', key: 'f' }))).toBeNull();
    expect(physicalMod(press({ ctrlKey: true, repeat: true, code: 'KeyF', key: 'f' }))).toBeNull();
    expect(physicalMod(press({ ctrlKey: true, isComposing: true, code: 'KeyG', key: 'g' }))).toBeNull();
    expect(physicalMod(press({ ctrlKey: true, metaKey: true, code: 'KeyF', key: 'f' }))).toBeNull();
    expect(physicalMod(press({ code: 'KeyF', key: 'f' }))).toBeNull();
  });
});

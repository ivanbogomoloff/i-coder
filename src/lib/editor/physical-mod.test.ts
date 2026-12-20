import { describe, expect, it } from 'vitest';
import {
  eventKeyMatchesLatin,
  latinKeyFromCode,
  matchesPhysical,
  physicalCode,
  physicalMod,
} from './physical-mod';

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

describe('physicalCode', () => {
  it('uses event.code on Latin and Russian layouts', () => {
    expect(physicalCode(press({ code: 'KeyS', key: 's' }))).toBe('KeyS');
    expect(physicalCode(press({ code: 'KeyS', key: 'ы' }))).toBe('KeyS');
    expect(physicalCode(press({ code: 'Slash', key: '.' }))).toBe('Slash');
  });

  it('falls back to a Latin letter, digit, or US punctuation when code is empty', () => {
    expect(physicalCode(press({ code: '', key: 'S' }))).toBe('KeyS');
    expect(physicalCode(press({ code: '', key: 'n' }))).toBe('KeyN');
    expect(physicalCode(press({ code: '', key: '3' }))).toBe('Digit3');
    expect(physicalCode(press({ code: '', key: '/' }))).toBe('Slash');
    expect(physicalCode(press({ code: '', key: '[' }))).toBe('BracketLeft');
  });

  it('maps а and п only when code is empty', () => {
    expect(physicalCode(press({ code: '', key: 'а' }))).toBe('KeyF');
    expect(physicalCode(press({ code: '', key: 'П' }))).toBe('KeyG');
    expect(physicalCode(press({ code: '', key: 'ы' }))).toBe('');
  });
});

describe('matchesPhysical', () => {
  it('matches Ctrl+S on a Russian layout by the physical key', () => {
    expect(matchesPhysical(press({ code: 'KeyS', key: 'ы' }), 'KeyS')).toBe(true);
    expect(matchesPhysical(press({ code: 'KeyS', key: 'ы' }), 'KeyN')).toBe(false);
  });

  it('matches a Latin letter when code is empty', () => {
    expect(matchesPhysical(press({ code: '', key: 'p' }), 'KeyP')).toBe(true);
  });
});

describe('latinKeyFromCode', () => {
  it('maps letters, digits, and shortcut punctuation', () => {
    expect(latinKeyFromCode('KeyS')).toBe('s');
    expect(latinKeyFromCode('Digit1')).toBe('1');
    expect(latinKeyFromCode('Slash')).toBe('/');
    expect(latinKeyFromCode('BracketLeft')).toBe('[');
    expect(latinKeyFromCode('BracketRight')).toBe(']');
    expect(latinKeyFromCode('Backslash')).toBe('\\');
    expect(latinKeyFromCode('Enter')).toBeNull();
  });
});

describe('eventKeyMatchesLatin', () => {
  it('accepts the Latin character and rejects a layout-specific letter', () => {
    expect(eventKeyMatchesLatin(press({ code: 'KeyS', key: 's' }))).toBe(true);
    expect(eventKeyMatchesLatin(press({ code: 'KeyS', key: 'S' }))).toBe(true);
    expect(eventKeyMatchesLatin(press({ code: 'KeyS', key: 'ы' }))).toBe(false);
    expect(eventKeyMatchesLatin(press({ code: 'Slash', key: '.' }))).toBe(false);
    expect(eventKeyMatchesLatin(press({ code: 'Slash', key: '/' }))).toBe(true);
  });
});

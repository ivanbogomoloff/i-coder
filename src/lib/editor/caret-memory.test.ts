import { describe, expect, it } from 'vitest';
import { clampCaret, rememberCaret, type CaretPlace } from './caret-memory';

function place(over: Partial<CaretPlace> = {}): CaretPlace {
  return { anchor: 10, head: 18, scrollTop: 240, scrollLeft: 12, ...over };
}

describe('caret memory', () => {
  it('stores a caret per path and replaces it on the next visit', () => {
    const places = new Map<string, CaretPlace>();
    rememberCaret(places, 'a.ts', place());
    rememberCaret(places, 'b.ts', place({ anchor: 1, head: 1, scrollTop: 0, scrollLeft: 0 }));
    rememberCaret(places, 'a.ts', place({ anchor: 40, head: 44, scrollTop: 800, scrollLeft: 0 }));

    expect(places.get('a.ts')).toEqual({ anchor: 40, head: 44, scrollTop: 800, scrollLeft: 0 });
    expect(places.get('b.ts')).toEqual({ anchor: 1, head: 1, scrollTop: 0, scrollLeft: 0 });
    expect(places.get('a.ts')).not.toBe(places.get('b.ts'));
  });

  it('does not alias the object passed in', () => {
    const places = new Map<string, CaretPlace>();
    const saved = place();
    rememberCaret(places, 'a.ts', saved);
    saved.anchor = 99;
    expect(places.get('a.ts')?.anchor).toBe(10);
  });

  it('clamps the selection to the document and keeps the scroll', () => {
    expect(clampCaret(place({ anchor: -4, head: 500 }), 20)).toEqual({
      anchor: 0,
      head: 20,
      scrollTop: 240,
      scrollLeft: 12,
    });
    expect(clampCaret(place(), 0)).toEqual({
      anchor: 0,
      head: 0,
      scrollTop: 240,
      scrollLeft: 12,
    });
  });
});

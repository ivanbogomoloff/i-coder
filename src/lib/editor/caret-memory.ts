export type CaretPlace = {
  anchor: number;
  head: number;
  scrollTop: number;
  scrollLeft: number;
};

/** Remember where the caret was in a file. A later visit replaces the previous place. */
export function rememberCaret(
  places: Map<string, CaretPlace>,
  path: string,
  place: CaretPlace,
): void {
  places.set(path, {
    anchor: place.anchor,
    head: place.head,
    scrollTop: place.scrollTop,
    scrollLeft: place.scrollLeft,
  });
}

/** Keep a stored selection inside the current document. Scroll offsets stay as they were. */
export function clampCaret(place: CaretPlace, docLength: number): CaretPlace {
  const max = Math.max(0, docLength);
  const clamp = (offset: number) => Math.min(Math.max(0, offset), max);
  return {
    anchor: clamp(place.anchor),
    head: clamp(place.head),
    scrollTop: place.scrollTop,
    scrollLeft: place.scrollLeft,
  };
}

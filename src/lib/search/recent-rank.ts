/**
 * Puts items whose path is in `recentPaths` first, in that list's order.
 * Items outside the list keep their original order. Paths that are not in
 * `items` are ignored, so a recent file that did not match the query is not added.
 */
export function preferRecent<T>(
  items: readonly T[],
  pathOf: (item: T) => string,
  recentPaths: readonly string[] | undefined,
): T[] {
  if (!recentPaths?.length || items.length < 2) return items.slice();

  const rank = new Map<string, number>();
  for (let i = 0; i < recentPaths.length; i++) {
    if (!rank.has(recentPaths[i])) rank.set(recentPaths[i], i);
  }

  const buckets = new Map<number, T[]>();
  const rest: T[] = [];
  for (const item of items) {
    const order = rank.get(pathOf(item));
    if (order === undefined) {
      rest.push(item);
      continue;
    }
    const bucket = buckets.get(order);
    if (bucket) bucket.push(item);
    else buckets.set(order, [item]);
  }
  if (buckets.size === 0) return items.slice();

  const ordered: T[] = [];
  for (let i = 0; i < recentPaths.length; i++) {
    const bucket = buckets.get(i);
    if (bucket) ordered.push(...bucket);
  }
  ordered.push(...rest);
  return ordered;
}

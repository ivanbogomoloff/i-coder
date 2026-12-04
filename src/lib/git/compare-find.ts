export type CompareFindHit = {
  path: string;
  kind: 'path' | 'text';
  from: number;
  to: number;
};

/** Как поиск страницы: заглавная буква включает учёт регистра. */
export function compareFindCaseSensitive(query: string): boolean {
  return query.toLowerCase() !== query;
}

/** Совпадения сверху вниз: у каждого файла сначала путь, затем текст текущей стороны. */
export function findCompareMatches(
  files: { path: string; text: string }[],
  query: string,
): CompareFindHit[] {
  if (!query) return [];
  const caseSensitive = compareFindCaseSensitive(query);
  const needle = caseSensitive ? query : query.toLowerCase();
  const hits: CompareFindHit[] = [];
  for (const file of files) {
    collect(hits, file.path, 'path', file.path, needle, caseSensitive);
    collect(hits, file.path, 'text', file.text, needle, caseSensitive);
  }
  return hits;
}

function collect(
  hits: CompareFindHit[],
  path: string,
  kind: CompareFindHit['kind'],
  text: string,
  needle: string,
  caseSensitive: boolean,
) {
  const hay = caseSensitive ? text : text.toLowerCase();
  let from = 0;
  while (from <= hay.length) {
    const at = hay.indexOf(needle, from);
    if (at < 0) break;
    hits.push({ path, kind, from: at, to: at + needle.length });
    from = at + needle.length;
  }
}

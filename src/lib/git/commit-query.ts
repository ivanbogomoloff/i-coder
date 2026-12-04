/** Совпадение темы сообщения или префикса хеша. Пустой запрос подходит всем. */
export function commitMatchesQuery(oid: string, message: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  if (message.toLowerCase().includes(needle)) return true;
  return oid.toLowerCase().startsWith(needle);
}

/** Полный oid: веб может прочитать коммит, не попавший в первую страницу истории. */
export function isFullCommitOid(query: string): boolean {
  return /^[0-9a-f]{40}$/i.test(query.trim());
}

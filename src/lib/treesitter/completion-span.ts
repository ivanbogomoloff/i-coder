export type MemberAccess = {
  op: '->' | '.' | '::';
  receiver: string | null;
};

export type CompletionSpan = {
  from: number;
  prefix: string;
  member?: MemberAccess;
};

export function parseMember(text: string, pos: number): { op: '->' | '.' | '::'; receiver: string | null; from: number; prefix: string } | null {
  const slice = text.length >= pos
    ? text.slice(Math.max(0, pos - 120), pos)
    : text.slice(Math.max(0, text.length - 120));
  const m = /(?:(->|\.|::))([\w$]*)$/.exec(slice);
  if (!m) return null;
  const op = m[1] as '->' | '.' | '::';
  const prefix = m[2];
  const opIdx = m.index;
  // If operator is single '.', make sure it's not preceded by '.' (spread/ellipsis) or a pure number literal
  if (op === '.') {
    if (opIdx > 0 && slice[opIdx - 1] === '.') return null;
    if (opIdx > 0 && /\d/.test(slice[opIdx - 1]) && !/[a-zA-Z_$]/.test(slice.slice(0, opIdx))) {
      return null;
    }
  }
  const beforeOp = slice.slice(0, opIdx).trimEnd();
  const recMatch = /([$\w]+(?:(?:->|\.|::)[$\w]+)*)$/.exec(beforeOp);
  const receiver = recMatch ? recMatch[1] : null;
  return {
    op,
    prefix,
    receiver,
    from: pos - prefix.length,
  };
}

/**
 * Extracts completion span, supporting member access (., ->, ::) and standard words.
 * Drop a leading `$` so names stored without it still match, and the dollar stays typed.
 */
export function completionSpan(
  from: number,
  text: string,
  docBefore?: string,
  pos?: number,
): CompletionSpan {
  if (docBefore != null && pos != null) {
    const mem = parseMember(docBefore, pos);
    if (mem) {
      return {
        from: mem.from,
        prefix: mem.prefix,
        member: { op: mem.op, receiver: mem.receiver },
      };
    }
  }
  if (text.startsWith('$')) return { from: from + 1, prefix: text.slice(1) };
  return { from, prefix: text };
}

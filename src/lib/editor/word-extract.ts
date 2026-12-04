const WORD_RE = /\b[_$A-Za-zÀ-ÿ][_$A-Za-z0-9À-ÿ]{2,}\b/g;

export type IndexRequest = {
  type: 'index';
  path: string;
  content: string;
  gen: number;
};

export type IndexResponse = {
  type: 'indexed';
  path: string;
  words: string[];
  gen: number;
};

/** Unique identifiers (length ≥ 3) from source text. */
export function extractWords(content: string): string[] {
  const seen = new Set<string>();
  WORD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = WORD_RE.exec(content)) !== null) {
    seen.add(m[0]);
  }
  return Array.from(seen);
}

import type { EmbeddingSearchHit } from '../embedding/service';
import type { SearchHit, SearchSnippetLine } from './types';

const MAX_SNIPPET_LINES = 8;
const MAX_LINE_CHARS = 240;

/** `L12 signature` lines produced by the code skeleton. */
const SIG_LINE = /^L(\d+)\s?(.*)$/;

/** Turns embedding chunks into project-search hits with a short snippet. */
export function embeddingHitsToSearchHits(hits: EmbeddingSearchHit[]): SearchHit[] {
  return hits.map((hit, index) => {
    const snippet = snippetFromChunk(hit);
    const first = snippet.find((row) => row.text.trim()) ?? snippet[0];
    return {
      kind: 'content',
      id: hit.id,
      path: hit.path,
      score: hits.length - index,
      line: hit.startLine > 0 ? hit.startLine : first?.line,
      endLine: hit.endLine,
      preview: first ? first.text.trim().slice(0, 120) : undefined,
      snippet,
    };
  });
}

function snippetFromChunk(hit: EmbeddingSearchHit): SearchSnippetLine[] {
  const body = stripHeader(hit, hit.text.split('\n'));
  const out: SearchSnippetLine[] = [];
  let fallbackLine = hit.startLine > 0 ? hit.startLine : 1;
  for (const raw of body) {
    if (out.length >= MAX_SNIPPET_LINES) break;
    const sig = SIG_LINE.exec(raw);
    if (sig) {
      const line = Number(sig[1]);
      out.push({ line, text: clip(sig[2] ?? '') });
      fallbackLine = line + 1;
      continue;
    }
    out.push({ line: fallbackLine, text: clip(raw) });
    fallbackLine += 1;
  }
  return out;
}

function stripHeader(hit: EmbeddingSearchHit, lines: string[]): string[] {
  const first = lines[0] ?? '';
  if (first === `${hit.path} L${hit.startLine}-${hit.endLine}`) return lines.slice(1);
  const escaped = hit.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^${escaped} L\\d+-\\d+$`).test(first)) return lines.slice(1);
  return lines;
}

function clip(text: string): string {
  return text.length > MAX_LINE_CHARS ? text.slice(0, MAX_LINE_CHARS) : text;
}

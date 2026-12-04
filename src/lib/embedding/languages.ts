import { languageIdForPath } from '../treesitter/languages';

/**
 * What the embedding index can read from a path. Tree-sitter covers source code,
 * yaml uses its own grammar (top-level keys), markdown is split by headings in plain text.
 */
export type EmbedKind = { kind: 'tree'; language: string } | { kind: 'yaml' } | { kind: 'markdown' };

const MARKDOWN_EXTS = new Set(['md', 'markdown']);
const YAML_EXTS = new Set(['yaml', 'yml']);

function extOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const base = i >= 0 ? path.slice(i + 1) : path;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

/** Embedding-only language map. Null means the file is never indexed. */
export function embedKindForPath(path: string): EmbedKind | null {
  const ext = extOf(path);
  if (MARKDOWN_EXTS.has(ext)) return { kind: 'markdown' };
  if (YAML_EXTS.has(ext)) return { kind: 'yaml' };
  const language = languageIdForPath(path);
  return language ? { kind: 'tree', language } : null;
}

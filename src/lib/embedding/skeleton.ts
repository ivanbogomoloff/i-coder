/** Tree-sitter node fields used to build a file skeleton. */
export interface SkelNode {
  type: string;
  startIndex: number;
  endIndex: number;
  startPosition: { row: number };
  endPosition: { row: number };
  namedChildCount: number;
  namedChild(index: number): SkelNode | null;
  childForFieldName?(name: string): SkelNode | null;
}

const DECL_TYPES = new Set([
  'function_declaration',
  'function_definition',
  'function_item',
  'function_signature_item',
  'generator_function_declaration',
  'method_declaration',
  'method_definition',
  'constructor_declaration',
  'class_declaration',
  'class_definition',
  'class_specifier',
  'abstract_class_declaration',
  'interface_declaration',
  'type_alias_declaration',
  'type_declaration',
  'type_item',
  'type_spec',
  'enum_declaration',
  'enum_item',
  'enum_specifier',
  'struct_item',
  'struct_specifier',
  'struct_declaration',
  'impl_item',
  'trait_item',
  'trait_definition',
  'mod_item',
  'module',
  'object_declaration',
  'object_definition',
  'record_declaration',
  'singleton_method',
  'method',
  'class',
  'FnProto',
]);

const BODY_TYPES = new Set([
  'statement_block',
  'block',
  'class_body',
  'compound_statement',
  'declaration_list',
  'field_declaration_list',
  'function_body',
  'body_statement',
  'enum_body',
  'interface_body',
  'block_node',
]);

const PASSTHROUGH = new Set([
  'export_statement',
  'export_declaration',
  'decorated_definition',
  'program',
  'source_file',
  'translation_unit',
  'module',
]);

const MAX_CHUNK = 6000;
const MAX_SIG = 240;

export type CodeChunk = {
  id: string;
  path: string;
  /** Text sent to the embedding model: `path Lstart-end` header, then `L{n}` signature lines. */
  text: string;
  hash: string;
  /** 1-based first line of the chunk range. */
  startLine: number;
  /** 1-based last line of the chunk range. */
  endLine: number;
};

/** One signature line before packing. `startLine`/`endLine` come from the declaration node. */
type SkelLine = { depth: number; text: string; startLine: number; endLine: number };

export function hashText(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export function skeletonChunks(path: string, source: string, root: SkelNode): CodeChunk[] {
  const lines: SkelLine[] = [];
  walk(root, source, 0, lines);
  // Scripts without class/function decls still need a searchable chunk.
  if (!lines.length) return fallbackChunks(path, source);
  return toChunks(path, pack(path, lines));
}

/** Node types that wrap the top-level mapping in a yaml tree. */
const YAML_CONTAINERS = new Set(['stream', 'document', 'block_node', 'block_mapping']);

/**
 * Yaml skeleton: one line per top-level key (`key:`), with its line range.
 * Nested keys are not listed; the chunk still carries the file's top-level outline.
 */
export function yamlChunks(path: string, source: string, root: SkelNode): CodeChunk[] {
  const lines: SkelLine[] = [];
  collectYamlKeys(root, source, lines);
  if (!lines.length) return fallbackChunks(path, source);
  return toChunks(path, pack(path, lines));
}

function collectYamlKeys(node: SkelNode, source: string, out: SkelLine[]) {
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (!child) continue;
    if (child.type === 'block_mapping_pair') {
      const key = typeof child.childForFieldName === 'function' ? child.childForFieldName('key') : null;
      const name = key ? source.slice(key.startIndex, key.endIndex).trim() : '';
      if (name) {
        out.push({
          depth: 0,
          text: `${name}:`,
          startLine: child.startPosition.row + 1,
          endLine: child.endPosition.row + 1,
        });
      }
      continue;
    }
    if (YAML_CONTAINERS.has(child.type)) collectYamlKeys(child, source, out);
  }
}

function toChunks(path: string, groups: PackedGroup[]): CodeChunk[] {
  return groups.map((group, index) => ({
    id: `${path}#${index}`,
    path,
    text: group.text,
    hash: hashText(group.text),
    startLine: group.startLine,
    endLine: group.endLine,
  }));
}

/** Path + truncated source when the AST has no indexable declarations. */
export function fallbackChunks(path: string, source: string): CodeChunk[] {
  const trimmed = source.trim();
  if (!trimmed) return [];
  const lineCount = Math.max(1, source.replace(/\s+$/, '').split('\n').length);
  const text = `${rangeHeader(path, 1, lineCount)}\n${trimmed}`.slice(0, MAX_CHUNK);
  return [{ id: `${path}#0`, path, text, hash: hashText(text), startLine: 1, endLine: lineCount }];
}

function rangeHeader(path: string, startLine: number, endLine: number): string {
  return `${path} L${startLine}-${endLine}`;
}

function walk(node: SkelNode, source: string, depth: number, out: SkelLine[]) {
  if (PASSTHROUGH.has(node.type)) {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) walk(child, source, depth, out);
    }
    return;
  }
  if (DECL_TYPES.has(node.type)) {
    const sig = signature(source, node);
    if (sig) {
      out.push({
        depth,
        text: sig,
        startLine: node.startPosition.row + 1,
        endLine: node.endPosition.row + 1,
      });
    }
    const body = bodyOf(node);
    if (body) {
      for (let i = 0; i < body.namedChildCount; i++) {
        const child = body.namedChild(i);
        if (child) walk(child, source, depth + 1, out);
      }
    }
    return;
  }
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child) walk(child, source, depth, out);
  }
}

function bodyOf(node: SkelNode): SkelNode | null {
  const named = typeof node.childForFieldName === 'function' ? node.childForFieldName('body') : null;
  if (named && BODY_TYPES.has(named.type)) return named;
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child && BODY_TYPES.has(child.type)) return child;
  }
  return null;
}

function signature(source: string, node: SkelNode): string {
  const body = bodyOf(node);
  const end = body ? body.startIndex : node.endIndex;
  let text = source.slice(node.startIndex, Math.max(node.startIndex, end));
  text = text.replace(/\s+/g, ' ').trim().replace(/[{:]\s*$/, '').trim();
  if (!text || text === node.type) return '';
  if (text.length > MAX_SIG) text = `${text.slice(0, MAX_SIG)}…`;
  return text;
}

type PackedGroup = { text: string; startLine: number; endLine: number };

/**
 * Greedy packing. A top-level declaration starts a new group when it would overflow
 * MAX_CHUNK; nested lines may overflow once, then the group is closed.
 * Each group's range is min(startLine)..max(endLine) over its signature lines.
 */
function pack(path: string, lines: SkelLine[]): PackedGroup[] {
  const out: PackedGroup[] = [];
  let rows: string[] = [];
  let bodyLen = 0;
  let start = 0;
  let end = 0;
  const flush = () => {
    if (!rows.length) return;
    out.push({ text: [rangeHeader(path, start, end), ...rows].join('\n'), startLine: start, endLine: end });
    rows = [];
    bodyLen = 0;
  };
  for (const line of lines) {
    const row = `L${line.startLine} ${'  '.repeat(line.depth)}${line.text}`;
    if (rows.length && line.depth === 0) {
      const nextSize =
        rangeHeader(path, Math.min(start, line.startLine), Math.max(end, line.endLine)).length + bodyLen + row.length + 1;
      if (nextSize > MAX_CHUNK) flush();
    }
    start = rows.length ? Math.min(start, line.startLine) : line.startLine;
    end = rows.length ? Math.max(end, line.endLine) : line.endLine;
    rows.push(row);
    bodyLen += row.length + 1;
    if (rangeHeader(path, start, end).length + bodyLen > MAX_CHUNK) flush();
  }
  flush();
  return out;
}

import type { CompletionItem, DefinitionResult, MemberAccess, RenameSpansResult, SymbolKind } from './types';
import { resolveModulePath } from './languages';
import { stdlibFor } from './stdlib';

export type Point = { row: number; column: number };

/** Subset of a Tree-sitter node used by the resolver. */
export interface SynNode {
  type: string;
  text: string;
  startIndex: number;
  endIndex: number;
  startPosition: Point;
  endPosition: Point;
  parent: SynNode | null;
  namedChildCount: number;
  childCount: number;
  child(index: number): SynNode | null;
  namedChild(index: number): SynNode | null;
  childForFieldName(fieldName: string): SynNode | null;
  fieldNameForChild(childIndex: number): string | null;
  descendantForIndex?(startIndex: number, endIndex?: number): SynNode | null;
}

export type SymbolInfo = {
  name: string;
  kind: SymbolKind;
  path: string;
  nameStart: number;
  nameEnd: number;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  scopeStart: number;
  scopeEnd: number;
  nodeStart: number;
  nodeEnd: number;
  container?: string;
  topLevel: boolean;
  importSource?: string;
  importExportName?: string;
  typeAnnotation?: string;
};

const IDENT_TYPES = new Set([
  'identifier',
  'property_identifier',
  'type_identifier',
  'field_identifier',
  'simple_identifier',
  'name',
  'constant',
]);

const TYPE_NODES = new Set([
  'type_annotation',
  'type_identifier',
  'named_type',
  'primitive_type',
  'predefined_type',
  'generic_type',
  'pointer_type',
  'reference_type',
  'array_type',
  'user_type',
  'object_type',
  'union_type',
  'constrained_type',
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
  'interface_body',
  'enum_body',
]);

const PARAM_LIST_TYPES = new Set([
  'parameters',
  'formal_parameters',
  'parameter_list',
  'function_value_parameters',
  'method_parameters',
]);

const ROOT_TYPES = new Set([
  'program',
  'module',
  'source_file',
  'document',
  'translation_unit',
  'compilation_unit',
]);

const FUNCTION_TYPES = new Set([
  'function_declaration',
  'function_definition',
  'function_item',
  'method_definition',
  'method_declaration',
  'method_signature',
  'method',
  'arrow_function',
  'anonymous_function_creation_expression',
  'function',
]);

const CLASS_TYPES = new Set([
  'class_declaration',
  'class_definition',
  'class_specifier',
  'class',
  'struct_item',
  'struct_specifier',
  'interface_declaration',
  'trait_item',
  'enum_declaration',
  'enum_item',
  'impl_item',
]);

const BLOCK_TYPES = new Set<string>([
  ...ROOT_TYPES,
  ...FUNCTION_TYPES,
  ...CLASS_TYPES,
  ...BODY_TYPES,
  'for_statement',
  'for_in_statement',
]);

const MEMBER_PARENTS = new Set([
  'member_expression',
  'member_call_expression',
  'member_access_expression',
  'attribute',
  'field_expression',
  'field_access',
  'selector_expression',
  'navigation_expression',
  'method_invocation',
]);

const SKIP_NAMES = new Set(['this', 'self', 'super', 'cls']);

const KEYWORDS: Record<string, string[]> = {
  javascript: ['async', 'await', 'class', 'const', 'function', 'import', 'export', 'let', 'new', 'return', 'if', 'else', 'for', 'while'],
  typescript: ['async', 'await', 'class', 'const', 'function', 'import', 'export', 'interface', 'let', 'new', 'return', 'type', 'if', 'else'],
  tsx: ['async', 'await', 'class', 'const', 'function', 'import', 'export', 'interface', 'let', 'new', 'return', 'type'],
  php: ['class', 'function', 'public', 'private', 'protected', 'return', 'if', 'else', 'foreach', 'new', 'namespace', 'use'],
  python: ['class', 'def', 'return', 'if', 'elif', 'else', 'for', 'while', 'import', 'from', 'with', 'as'],
  go: ['func', 'type', 'struct', 'interface', 'return', 'if', 'else', 'for', 'range', 'package', 'var', 'const'],
  rust: ['fn', 'struct', 'enum', 'impl', 'trait', 'let', 'mut', 'pub', 'return', 'if', 'else', 'for', 'while', 'use'],
  java: ['class', 'interface', 'public', 'private', 'protected', 'return', 'if', 'else', 'new', 'void', 'static'],
  c: ['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'return', 'struct', 'enum', 'typedef', 'sizeof', 'const', 'static', 'void'],
  cpp: ['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'return', 'struct', 'enum', 'typedef', 'sizeof', 'const', 'static', 'void', 'class', 'public', 'private', 'protected', 'namespace', 'template', 'new', 'delete', 'try', 'catch', 'virtual', 'using', 'nullptr'],
  c_sharp: ['class', 'interface', 'public', 'private', 'protected', 'return', 'if', 'else', 'for', 'foreach', 'while', 'new', 'void', 'static', 'var', 'using', 'namespace', 'async', 'await', 'struct', 'enum'],
  ruby: ['class', 'module', 'def', 'end', 'if', 'elsif', 'else', 'unless', 'while', 'for', 'do', 'return', 'yield', 'begin', 'rescue'],
  kotlin: ['fun', 'class', 'interface', 'object', 'val', 'var', 'if', 'else', 'when', 'for', 'while', 'return', 'import', 'override', 'null', 'true', 'false'],
  lua: ['function', 'local', 'if', 'then', 'else', 'elseif', 'end', 'for', 'while', 'do', 'return', 'and', 'or', 'not', 'nil', 'true', 'false'],
  scala: ['class', 'object', 'trait', 'def', 'val', 'var', 'if', 'else', 'for', 'while', 'match', 'case', 'import', 'extends', 'new', 'override', 'true', 'false'],
  zig: ['const', 'var', 'fn', 'pub', 'if', 'else', 'for', 'while', 'switch', 'return', 'struct', 'enum', 'try', 'catch', 'defer', 'comptime'],
  dart: ['class', 'if', 'else', 'for', 'while', 'return', 'var', 'final', 'const', 'void', 'import', 'async', 'await', 'true', 'false', 'null'],
  bash: ['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'do', 'done', 'case', 'esac', 'in', 'function', 'return'],
};

type WalkCtx = {
  path: string;
  className: string | null;
  out: SymbolInfo[];
};

export function normalizeName(text: string): string {
  let trimmed = text.trim();
  if (trimmed.startsWith(':')) trimmed = trimmed.slice(1).trim();
  if (trimmed.startsWith('?')) trimmed = trimmed.slice(1).trim();
  if (trimmed.startsWith('\\')) trimmed = trimmed.slice(1).trim();
  return trimmed.startsWith('$') ? trimmed.slice(1) : trimmed;
}

export function matchesClass(containerName?: string, targetName?: string): boolean {
  if (!containerName || !targetName) return false;
  const c = containerName.toLowerCase().replace(/^[\\$]+/, '');
  const t = targetName.toLowerCase().replace(/^[\\$]+/, '');
  if (c === t) return true;
  const cShort = c.split('\\').pop() ?? c;
  const tShort = t.split('\\').pop() ?? t;
  if (cShort === tShort) return true;
  const cClean = cShort.replace(/interface$/, '');
  const tClean = tShort.replace(/interface$/, '');
  if (cClean && cClean === tClean) return true;
  return false;
}

export function isPublicSymbol(symbol: SymbolInfo): boolean {
  if (symbol.importSource) return false;
  if (symbol.kind === 'method' || symbol.kind === 'property') return !!symbol.container;
  if (symbol.kind === 'parameter' || symbol.kind === 'variable') return false;
  return symbol.topLevel;
}

export function toDefinitionResult(symbol: SymbolInfo): DefinitionResult {
  return {
    targetPath: symbol.path,
    startLine: symbol.startLine,
    startColumn: symbol.startColumn,
    endLine: symbol.endLine,
    endColumn: symbol.endColumn,
    symbolName: symbol.name,
    kind: symbol.kind,
  };
}

function fieldName(parent: SynNode, child: SynNode): string | null {
  for (let i = 0; i < parent.childCount; i++) {
    const current = parent.child(i);
    if (current === child) return parent.fieldNameForChild(i);
  }
  for (let i = 0; i < parent.childCount; i++) {
    const current = parent.child(i);
    if (
      current &&
      current.type === child.type &&
      current.startIndex === child.startIndex &&
      current.endIndex === child.endIndex
    ) {
      return parent.fieldNameForChild(i);
    }
  }
  return null;
}

function readIdent(node: SynNode, depth = 0): { name: string; node: SynNode } | null {
  if (depth > 8) return null;
  if (IDENT_TYPES.has(node.type) && node.type !== 'type_identifier') {
    const name = normalizeName(node.text);
    if (!name || SKIP_NAMES.has(name)) return null;
    return { name, node };
  }
  if (node.type === 'type_identifier' || node.type === 'field_identifier' || node.type === 'property_identifier') {
    const name = normalizeName(node.text);
    if (!name || SKIP_NAMES.has(name)) return null;
    return { name, node };
  }
  if (node.type === 'variable_name') {
    const inner = node.childForFieldName('name') ?? node.namedChild(0);
    return inner ? readIdent(inner, depth + 1) : null;
  }
  if (
    node.type === 'qualified_identifier' ||
    node.type === 'scoped_identifier' ||
    node.type === 'namespace_identifier'
  ) {
    let last: SynNode | null = null;
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child && IDENT_TYPES.has(child.type)) last = child;
    }
    return last ? readIdent(last, depth + 1) : null;
  }
  for (const field of ['name', 'declarator', 'pattern', 'property']) {
    const via = node.childForFieldName(field);
    if (!via) continue;
    const got = readIdent(via, depth + 1);
    if (got) return got;
  }
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (!child) continue;
    if (BODY_TYPES.has(child.type) || PARAM_LIST_TYPES.has(child.type)) continue;
    if (TYPE_NODES.has(child.type)) continue;
    const got = readIdent(child, depth + 1);
    if (got) return got;
  }
  return null;
}

function nearest(start: SynNode | null, types: Set<string>): SynNode | null {
  let current = start;
  while (current) {
    if (types.has(current.type)) return current;
    current = current.parent;
  }
  return null;
}

function scopeFor(kind: SymbolKind, defNode: SynNode): SynNode {
  if (kind === 'parameter') {
    return nearest(defNode, FUNCTION_TYPES) ?? defNode.parent ?? defNode;
  }
  if (kind === 'method' || kind === 'property') {
    return nearest(defNode.parent, CLASS_TYPES) ?? nearest(defNode.parent, BODY_TYPES) ?? defNode.parent ?? defNode;
  }
  if (kind === 'function' || kind === 'class' || kind === 'type') {
    return nearest(defNode.parent, BLOCK_TYPES) ?? defNode.parent ?? defNode;
  }
  return nearest(defNode.parent, BLOCK_TYPES) ?? defNode.parent ?? defNode;
}

function directlyInClass(node: SynNode): boolean {
  let current = node.parent;
  while (current) {
    if (FUNCTION_TYPES.has(current.type)) return false;
    if (current.type === 'declaration_list') {
      const parent = current.parent;
      if (parent && (CLASS_TYPES.has(parent.type) || parent.type === 'impl_item')) return true;
    } else if (CLASS_TYPES.has(current.type) || current.type === 'class_body') {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function pushSymbol(
  ctx: WalkCtx,
  nameNode: SynNode,
  defNode: SynNode,
  kind: SymbolKind,
  extra?: {
    container?: string;
    importSource?: string;
    importExportName?: string;
    scope?: SynNode;
    typeAnnotation?: string;
  },
): void {
  const name = normalizeName(nameNode.text);
  if (!name || SKIP_NAMES.has(name) || name === '_') return;
  const scope = extra?.scope ?? scopeFor(kind, defNode);
  ctx.out.push({
    name,
    kind,
    path: ctx.path,
    nameStart: nameNode.startIndex,
    nameEnd: nameNode.endIndex,
    startLine: nameNode.startPosition.row + 1,
    startColumn: nameNode.startPosition.column,
    endLine: nameNode.endPosition.row + 1,
    endColumn: nameNode.endPosition.column,
    scopeStart: scope.startIndex,
    scopeEnd: scope.endIndex,
    nodeStart: defNode.startIndex,
    nodeEnd: defNode.endIndex,
    container: extra?.container ?? (kind === 'method' || kind === 'property' ? ctx.className ?? undefined : undefined),
    topLevel: scope.parent == null || ROOT_TYPES.has(scope.type),
    importSource: extra?.importSource,
    importExportName: extra?.importExportName,
    typeAnnotation: extra?.typeAnnotation,
  });
}

function addIdents(
  node: SynNode,
  defNode: SynNode,
  kind: SymbolKind,
  ctx: WalkCtx,
  scope?: SynNode,
  typeAnnotation?: string,
): void {
  if (TYPE_NODES.has(node.type)) return;
  if (IDENT_TYPES.has(node.type) && node.type !== 'type_identifier') {
    pushSymbol(ctx, node, defNode, kind, { scope, typeAnnotation });
    return;
  }
  if (
    node.type === 'pattern_list' ||
    node.type === 'tuple' ||
    node.type === 'tuple_pattern' ||
    node.type === 'expression_list' ||
    node.type === 'list_splat_pattern' ||
    node.type === 'list_pattern'
  ) {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) addIdents(child, defNode, kind, ctx, scope, typeAnnotation);
    }
  }
}

const PHP_PARAMETERS = new Set([
  'simple_parameter',
  'variadic_parameter',
  'property_promotion_parameter',
]);

function addParams(params: SynNode, fn: SynNode, ctx: WalkCtx): void {
  const visit = (node: SynNode) => {
    if (TYPE_NODES.has(node.type)) return;
    if (PHP_PARAMETERS.has(node.type)) {
      const nameNode = node.childForFieldName('name');
      const typeNode = node.childForFieldName('type');
      const ident = nameNode ? readIdent(nameNode) : null;
      const typeAnnotation = typeNode ? normalizeName(typeNode.text) : undefined;
      if (ident) {
        pushSymbol(ctx, ident.node, fn, 'parameter', { typeAnnotation });
        if (node.type === 'property_promotion_parameter') {
          pushSymbol(ctx, ident.node, node, 'property', {
            container: ctx.className ?? undefined,
            typeAnnotation,
          });
        }
      }
      return;
    }
    if (node.type === 'variable_name') {
      const inner = node.childForFieldName('name') ?? node.namedChild(0);
      if (inner) visit(inner);
      return;
    }
    if (IDENT_TYPES.has(node.type) && node.type !== 'type_identifier') {
      const parentType = node.parent?.type ?? '';
      const field = node.parent ? fieldName(node.parent, node) : null;
      const bindingParent =
        parentType === 'parameters' ||
        parentType === 'formal_parameters' ||
        parentType === 'method_parameters' ||
        parentType === 'parameter_list';
      const bindingField = field === 'name' || field === 'pattern' || field === 'declarator';
      if (bindingParent || bindingField) {
        const typeNode = node.parent?.childForFieldName('type');
        const typeAnnotation = typeNode ? normalizeName(typeNode.text) : undefined;
        pushSymbol(ctx, node, fn, 'parameter', { typeAnnotation });
        if (
          node.parent &&
          (node.parent.childForFieldName('accessibility') ||
            node.parent.namedChild(0)?.type === 'accessibility_modifier')
        ) {
          pushSymbol(ctx, node, node.parent, 'property', {
            container: ctx.className ?? undefined,
            typeAnnotation,
          });
        }
      }
      return;
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) visit(child);
    }
  };
  visit(params);
}

function directParamList(node: SynNode): SynNode | null {
  const field = node.childForFieldName('parameters');
  if (field) return field;
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child && PARAM_LIST_TYPES.has(child.type)) return child;
  }
  return null;
}

function stripQuotes(text: string): string {
  const trimmed = text.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function collectImport(node: SynNode, ctx: WalkCtx, scope: SynNode): void {
  const source = node.childForFieldName('source');
  const spec = source ? stripQuotes(source.text) : '';
  const visit = (current: SynNode) => {
    if (current.type === 'import_specifier') {
      const exported = current.childForFieldName('name');
      const alias = current.childForFieldName('alias');
      const local = alias ?? exported;
      if (local && exported) {
        pushSymbol(ctx, local, current, 'variable', {
          scope,
          importSource: spec,
          importExportName: normalizeName(exported.text),
        });
      }
      return;
    }
    if (current.type === 'identifier' && current.parent?.type === 'import_clause') {
      pushSymbol(ctx, current, current, 'variable', {
        scope,
        importSource: spec,
        importExportName: 'default',
      });
      return;
    }
    for (let i = 0; i < current.namedChildCount; i++) {
      const child = current.namedChild(i);
      if (child) visit(child);
    }
  };
  visit(node);
}

const BINDING_LISTS = new Set([
  'expression_list',
  'variable_list',
  'list_literal',
  'pair',
  'pattern_list',
  'tuple',
  'tuple_pattern',
  'list_pattern',
  'list_splat_pattern',
  'variable',
]);

const NOT_A_BINDING = new Set([
  'subscript_expression',
  'index_expression',
  'member_access_expression',
  'member_expression',
  'attribute',
  'field_expression',
  'field_access',
  'selector_expression',
]);

function alreadyBound(ctx: WalkCtx, name: string, scope: SynNode): boolean {
  return ctx.out.some(
    (symbol) =>
      symbol.kind === 'variable' &&
      symbol.name === name &&
      symbol.scopeStart === scope.startIndex &&
      symbol.scopeEnd === scope.endIndex,
  );
}

function pushBinding(
  ctx: WalkCtx,
  nameNode: SynNode,
  defNode: SynNode,
  scope?: SynNode,
  typeAnnotation?: string,
): void {
  const ident = readIdent(nameNode);
  if (!ident) return;
  const resolved = scope ?? scopeFor('variable', defNode);
  if (alreadyBound(ctx, ident.name, resolved)) return;
  pushSymbol(ctx, ident.node, defNode, 'variable', { scope: resolved, typeAnnotation });
}

function detectTypeFromValue(valueNode: SynNode | null | undefined): string | undefined {
  if (!valueNode) return undefined;
  if (
    valueNode.type === 'object_creation_expression' ||
    valueNode.type === 'new_expression'
  ) {
    const classNode =
      valueNode.childForFieldName('class') ??
      valueNode.childForFieldName('constructor') ??
      valueNode.namedChild(0);
    if (classNode) return normalizeName(classNode.text);
  }
  if (valueNode.type === 'scoped_call_expression') {
    const scope = valueNode.childForFieldName('scope') ?? valueNode.namedChild(0);
    if (scope) return normalizeName(scope.text);
  }
  if (
    valueNode.type === 'boolean' ||
    valueNode.type === 'true' ||
    valueNode.type === 'false' ||
    valueNode.text === 'true' ||
    valueNode.text === 'false'
  ) {
    return 'bool';
  }
  return undefined;
}

/** Plain names on the left of an assignment. Element and field writes are uses, not declarations. */
function collectBindings(
  node: SynNode,
  defNode: SynNode,
  ctx: WalkCtx,
  scope?: SynNode,
  typeAnnotation?: string,
): void {
  if (NOT_A_BINDING.has(node.type)) return;
  if (node.type === 'variable_name' || (IDENT_TYPES.has(node.type) && node.type !== 'type_identifier')) {
    pushBinding(ctx, node, defNode, scope, typeAnnotation);
    return;
  }
  if (!BINDING_LISTS.has(node.type)) return;
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child) collectBindings(child, defNode, ctx, scope, typeAnnotation);
  }
}

function assignmentLeft(node: SynNode): SynNode | null {
  return node.childForFieldName('left') ?? node.namedChild(0);
}

function variableKind(node: SynNode): SymbolKind {
  const value = node.childForFieldName('value');
  if (value?.type === 'arrow_function' || value?.type === 'function' || value?.type === 'function_definition') {
    return 'function';
  }
  if (value?.type === 'class' || value?.type === 'class_declaration') return 'class';
  const parent = node.parent;
  if (parent?.type === 'lexical_declaration') {
    const kindNode = parent.childForFieldName('kind');
    if (kindNode?.text === 'const') return 'constant';
  }
  return 'variable';
}

function tryAdd(node: SynNode, ctx: WalkCtx): void {
  switch (node.type) {
    case 'function_declaration':
    case 'function_definition':
    case 'function_item':
    case 'function': {
      const ident = readIdent(node);
      if (!ident) return;
      const kind: SymbolKind = directlyInClass(node) ? 'method' : 'function';
      pushSymbol(ctx, ident.node, node, kind);
      return;
    }
    case 'method_definition':
    case 'method_declaration':
    case 'method_signature':
    case 'method': {
      const ident = readIdent(node);
      if (!ident) return;
      pushSymbol(ctx, ident.node, node, 'method');
      return;
    }
    case 'class_declaration':
    case 'class_definition':
    case 'class_specifier':
    case 'class':
    case 'struct_item':
    case 'struct_specifier': {
      const ident = readIdent(node);
      if (!ident) return;
      pushSymbol(ctx, ident.node, node, 'class');
      return;
    }
    case 'interface_declaration':
    case 'trait_item':
    case 'enum_declaration':
    case 'enum_item':
    case 'type_alias_declaration':
    case 'type_spec':
    case 'type_item':
    case 'type_parameter': {
      const ident = readIdent(node);
      if (!ident) return;
      pushSymbol(ctx, ident.node, node, 'type');
      return;
    }
    case 'variable_declarator': {
      if (node.parent?.type === 'field_declaration') return;
      const ident = readIdent(node);
      if (!ident) return;
      const value = node.childForFieldName('value');
      const typeNode = node.childForFieldName('type') ?? node.parent?.childForFieldName('type');
      const typeAnnotation = typeNode ? normalizeName(typeNode.text) : detectTypeFromValue(value);
      pushSymbol(ctx, ident.node, node, variableKind(node), { typeAnnotation });
      return;
    }
    case 'field_definition':
    case 'public_field_definition':
    case 'property_element': {
      const ident = readIdent(node);
      if (!ident) return;
      pushSymbol(ctx, ident.node, node, 'property');
      return;
    }
    case 'property_declaration': {
      const nameNode = node.childForFieldName('name');
      if (!nameNode) return;
      const ident = readIdent(nameNode);
      if (!ident) return;
      pushSymbol(ctx, ident.node, node, 'property');
      return;
    }
    case 'field_declaration': {
      const declarator = node.childForFieldName('declarator');
      const ident = readIdent(node);
      if (!ident) return;
      const kind: SymbolKind = declarator?.type === 'function_declarator' ? 'method' : 'property';
      pushSymbol(ctx, ident.node, node, kind);
      return;
    }
    case 'short_var_declaration': {
      const left = node.childForFieldName('left');
      const right = node.childForFieldName('right');
      const typeAnnotation = detectTypeFromValue(right);
      if (left) addIdents(left, node, 'variable', ctx, undefined, typeAnnotation);
      return;
    }
    case 'var_spec': {
      const ident = readIdent(node);
      if (!ident) return;
      pushSymbol(ctx, ident.node, node, 'variable');
      return;
    }
    case 'const_spec':
    case 'const_item': {
      const ident = readIdent(node);
      if (!ident) return;
      pushSymbol(ctx, ident.node, node, 'constant');
      return;
    }
    case 'let_declaration': {
      const pattern = node.childForFieldName('pattern');
      if (!pattern) return;
      addIdents(pattern, node, 'variable', ctx);
      return;
    }
    case 'assignment':
    case 'assignment_expression':
    case 'assignment_statement': {
      const left = assignmentLeft(node);
      const right = node.childForFieldName('right');
      const typeAnnotation = detectTypeFromValue(right);
      if (left) collectBindings(left, node, ctx, undefined, typeAnnotation);
      return;
    }
    case 'foreach_statement': {
      const body = node.childForFieldName('body') ?? undefined;
      let skippedIterable = false;
      for (let i = 0; i < node.namedChildCount; i++) {
        const child = node.namedChild(i);
        if (!child || child === body) continue;
        if (!skippedIterable) {
          skippedIterable = true;
          continue;
        }
        collectBindings(child, child, ctx, body);
      }
      return;
    }
    case 'init_declarator':
    case 'variable_declaration': {
      const ident = readIdent(node);
      if (ident) pushBinding(ctx, ident.node, node);
      return;
    }
    case 'local_variable_declaration': {
      for (let i = 0; i < node.namedChildCount; i++) {
        const child = node.namedChild(i);
        if (child?.type === 'variable_list') collectBindings(child, node, ctx);
      }
      return;
    }
    case 'for_statement': {
      const left = node.childForFieldName('left');
      if (left) addIdents(left, node, 'variable', ctx, node);
      return;
    }
    default:
      return;
  }
}

function walk(node: SynNode, ctx: WalkCtx, root: SynNode): void {
  if (node.type === 'import_statement' || node.type === 'import_declaration') {
    collectImport(node, ctx, root);
  }
  if (node.type === 'impl_item') {
    const typeNode = node.childForFieldName('type');
    const ident = typeNode ? readIdent(typeNode) : null;
    const next: WalkCtx = { ...ctx, className: ident?.name ?? ctx.className };
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) walk(child, next, root);
    }
    return;
  }

  tryAdd(node, ctx);
  if (FUNCTION_TYPES.has(node.type)) {
    const params = directParamList(node);
    if (params) addParams(params, node, ctx);
  }

  let className = ctx.className;
  if (CLASS_TYPES.has(node.type) && node.type !== 'impl_item') {
    const ident = readIdent(node);
    if (ident) className = ident.name;
  }
  const next: WalkCtx = className === ctx.className ? ctx : { ...ctx, className };
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child) walk(child, next, root);
  }
}

export function collectSymbols(root: SynNode, path: string): SymbolInfo[] {
  const ctx: WalkCtx = { path, className: null, out: [] };
  walk(root, ctx, root);
  const seen = new Set<string>();
  const unique: SymbolInfo[] = [];
  for (const symbol of ctx.out) {
    const key = `${symbol.kind}:${symbol.name}:${symbol.nameStart}:${symbol.importSource ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(symbol);
  }
  return unique;
}

function nodeAt(root: SynNode, index: number): SynNode {
  let node = root;
  let moved = true;
  while (moved) {
    moved = false;
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.startIndex === child.endIndex) continue;
      if (child.startIndex <= index && index < child.endIndex) {
        node = child;
        moved = true;
        break;
      }
    }
  }
  return node;
}

function identFrom(root: SynNode, index: number): SynNode | null {
  let node: SynNode | null = nodeAt(root, index);
  if (node.type === 'variable_name') {
    const inner = node.childForFieldName('name') ?? node.namedChild(0);
    if (inner && IDENT_TYPES.has(inner.type)) return inner;
  }
  while (node && !IDENT_TYPES.has(node.type)) node = node.parent;
  return node;
}

function identifierAt(root: SynNode, index: number): SynNode | null {
  return identFrom(root, index) ?? (index > 0 ? identFrom(root, index - 1) : null);
}

function childByFields(node: SynNode, fields: string[]): SynNode | null {
  for (const field of fields) {
    const child = node.childForFieldName(field);
    if (child) return child;
  }
  return null;
}

function isReceiverSelf(name: string | null): boolean {
  return (
    name === 'this' ||
    name === 'self' ||
    name === 'super' ||
    name === 'cls' ||
    name === 'static' ||
    name === 'parent'
  );
}

function memberTarget(usage: SynNode): { self: boolean; objectName: string | null; call: boolean } | null {
  const parent = usage.parent;
  if (!parent) return null;
  if (parent.type === 'method_invocation') {
    const objectNode = parent.childForFieldName('object');
    const nameNode = parent.childForFieldName('name');
    if (!objectNode || !nameNode || nameNode.startIndex !== usage.startIndex) return null;
    const objectName = normalizeName(objectNode.text);
    const self = isReceiverSelf(objectName);
    return { self, objectName: self ? null : objectName, call: true };
  }
  if (parent.type === 'scoped_call_expression' || parent.type === 'class_constant_access_expression') {
    const objectNode = parent.childForFieldName('scope') ?? parent.namedChild(0);
    const nameNode = parent.childForFieldName('name');
    if (!nameNode || nameNode.startIndex !== usage.startIndex) return null;
    const objectName = objectNode ? normalizeName(objectNode.text) : null;
    const self = isReceiverSelf(objectName);
    return { self, objectName: self ? null : objectName, call: parent.type === 'scoped_call_expression' };
  }
  if (!MEMBER_PARENTS.has(parent.type)) return null;
  const prop = childByFields(parent, ['property', 'attribute', 'field', 'name']);
  if (!prop || prop.startIndex !== usage.startIndex || prop.type !== usage.type) return null;
  const objectNode = childByFields(parent, ['object', 'value', 'operand']);
  const objectName = objectNode ? normalizeName(objectNode.text) : null;
  const self = isReceiverSelf(objectName);
  const call =
    parent.type === 'member_call_expression' ||
    parent.parent?.type === 'call_expression' ||
    parent.parent?.type === 'call' ||
    parent.parent?.type === 'function_call_expression';
  return { self, objectName: self ? null : objectName, call };
}

function preferredKinds(usage: SynNode): SymbolKind[] | null {
  const parent = usage.parent;
  if (!parent) return null;
  if (parent.type === 'new_expression' || parent.type === 'object_creation_expression') {
    return ['class', 'type'];
  }
  const call =
    parent.type === 'call_expression' ||
    parent.type === 'call' ||
    parent.type === 'function_call_expression' ||
    parent.type === 'method_invocation';
  if (!call) return null;
  const fn = parent.childForFieldName('function') ?? parent.childForFieldName('name');
  if (fn && fn.startIndex === usage.startIndex) return ['function', 'method', 'variable', 'constant'];
  return null;
}

function best(hits: SymbolInfo[], usageIndex: number, usageStart: number): SymbolInfo | null {
  if (!hits.length) return null;
  const others = hits.filter((hit) => hit.nameStart !== usageStart);
  const pool = others.length ? others : hits;
  const before = pool.filter((hit) => hit.nameStart < usageIndex);
  const ranked = (before.length ? before : pool).slice().sort((a, b) => b.nameStart - a.nameStart);
  return ranked[0] ?? null;
}

function pickNamed(
  hits: SymbolInfo[],
  usageIndex: number,
  usageStart: number,
  prefer: SymbolKind[] | null,
): SymbolInfo | null {
  if (!hits.length) return null;
  if (!prefer) return best(hits, usageIndex, usageStart);
  const filtered = hits.filter((hit) => prefer.includes(hit.kind));
  return best(filtered.length ? filtered : hits, usageIndex, usageStart);
}

export function containerAt(local: SymbolInfo[], index: number): string | null {
  const nested = local.filter(
    (symbol) => symbol.container && symbol.nodeStart <= index && index < symbol.nodeEnd,
  );
  nested.sort((a, b) => a.nodeEnd - a.nodeStart - (b.nodeEnd - b.nodeStart));
  if (nested[0]?.container) return nested[0].container;
  const classes = local.filter(
    (symbol) =>
      (symbol.kind === 'class' || symbol.kind === 'type') &&
      symbol.nodeStart <= index &&
      index < symbol.nodeEnd,
  );
  classes.sort((a, b) => a.nodeEnd - a.nodeStart - (b.nodeEnd - b.nodeStart));
  if (classes[0]?.name) return classes[0].name;

  const inScope = local.filter(
    (symbol) => symbol.container && symbol.scopeStart <= index && index <= symbol.scopeEnd,
  );
  if (inScope[0]?.container) return inScope[0].container;

  const uniqueContainers = new Set(local.map((s) => s.container).filter(Boolean));
  if (uniqueContainers.size === 1) return [...uniqueContainers][0] as string;

  return null;
}

export type EnclosingSymbols = {
  className: string;
  methodName: string;
};

/** Smallest enclosing class/type and method/function at `index`, if any. */
export function enclosingAt(local: SymbolInfo[], index: number): EnclosingSymbols {
  const className = containerAt(local, index) ?? '';
  const methods = local.filter(
    (symbol) =>
      (symbol.kind === 'method' || symbol.kind === 'function') &&
      symbol.nodeStart <= index &&
      index < symbol.nodeEnd,
  );
  methods.sort((a, b) => a.nodeEnd - a.nodeStart - (b.nodeEnd - b.nodeStart));
  return {
    className,
    methodName: methods[0]?.name ?? '',
  };
}

function pickCrossFile(candidates: SymbolInfo[], container: string | null): SymbolInfo | null {
  if (!candidates.length) return null;
  if (container) {
    const inClass = candidates.filter((symbol) => symbol.container === container);
    if (inClass.length === 1) return inClass[0];
    if (inClass.length > 1) return inClass[0];
  }
  if (candidates.length === 1) return candidates[0];
  return null;
}

function isNavigable(symbol: SymbolInfo): boolean {
  if (symbol.importSource) return false;
  return (
    symbol.kind === 'function' ||
    symbol.kind === 'class' ||
    symbol.kind === 'type' ||
    symbol.kind === 'method' ||
    symbol.kind === 'constant' ||
    symbol.kind === 'property' ||
    symbol.topLevel
  );
}

function followImport(
  symbol: SymbolInfo,
  local: SymbolInfo[],
  lookup: (name: string) => SymbolInfo[],
  hasPath: (path: string) => boolean,
  depth: number,
  seen: Set<string>,
): SymbolInfo {
  if (!symbol.importSource || depth > 4) return symbol;
  const key = `${symbol.path}|${symbol.importSource}|${symbol.importExportName ?? ''}`;
  if (seen.has(key)) return symbol;
  seen.add(key);
  const target = resolveModulePath(symbol.path, symbol.importSource, hasPath);
  if (!target) return symbol;
  const exported = symbol.importExportName && symbol.importExportName !== 'default'
    ? symbol.importExportName
    : symbol.name;
  const hits = [...local, ...lookup(exported)].filter(
    (item) => item.path === target && item.name === exported && isNavigable(item),
  );
  const next = hits.find((item) => item.kind === 'function' || item.kind === 'class' || item.kind === 'type') ?? hits[0];
  if (!next) return symbol;
  return followImport(next, local, lookup, hasPath, depth + 1, seen);
}

type BindingHit = { symbol: SymbolInfo; remote: boolean };

function finishBinding(symbol: SymbolInfo, path: string): BindingHit {
  return { symbol, remote: symbol.path !== path };
}

/** Same scope walk as `resolveDefinition`, without following imports out of the file. */
function bindingAt(
  root: SynNode,
  index: number,
  path: string,
  local: SymbolInfo[],
  lookup: (name: string) => SymbolInfo[],
): BindingHit | null {
  const usage = identifierAt(root, index);
  if (!usage) return null;
  const name = normalizeName(usage.text);
  if (!name || SKIP_NAMES.has(name)) return null;
  const prefer = preferredKinds(usage);

  const member = memberTarget(usage);
  if (member) {
    const preferMember: SymbolKind[] = member.call
      ? ['method', 'function', 'property']
      : ['property', 'method', 'constant'];
    const container = member.self ? containerAt(local, index) : member.objectName;
    let candidates = local.filter(
      (symbol) =>
        symbol.name === name &&
        (symbol.kind === 'method' ||
          symbol.kind === 'property' ||
          symbol.kind === 'function' ||
          symbol.kind === 'constant'),
    );
    if (container) {
      const inContainer = candidates.filter((symbol) => symbol.container === container);
      if (inContainer.length) candidates = inContainer;
    }
    const localHit = pickNamed(candidates, index, usage.startIndex, preferMember);
    if (localHit && localHit.nameStart !== usage.startIndex) return finishBinding(localHit, path);
    let remote = lookup(name).filter(
      (symbol) =>
        symbol.path !== path &&
        (symbol.kind === 'method' || symbol.kind === 'function' || symbol.kind === 'property'),
    );
    if (container) {
      const inContainer = remote.filter((symbol) => symbol.container === container);
      if (inContainer.length) remote = inContainer;
    }
    const remoteHit = pickCrossFile(remote, container);
    if (remoteHit) return finishBinding(remoteHit, path);
    if (localHit) return finishBinding(localHit, path);
    return null;
  }

  let scope: SynNode | null = usage.parent;
  while (scope) {
    const hits = local.filter(
      (symbol) =>
        symbol.name === name &&
        symbol.scopeStart === scope!.startIndex &&
        symbol.scopeEnd === scope!.endIndex &&
        symbol.kind !== 'method' &&
        symbol.kind !== 'property',
    );
    if (hits.length) {
      const chosen = pickNamed(hits, index, usage.startIndex, prefer);
      if (chosen) return finishBinding(chosen, path);
    }
    scope = scope.parent;
  }

  const parent = usage.parent;
  const unqualifiedMethod = parent?.type === 'method_invocation' && !parent.childForFieldName('object');
  if (unqualifiedMethod || prefer?.includes('function')) {
    const container = containerAt(local, index);
    const methods = local.filter(
      (symbol) => symbol.name === name && (symbol.kind === 'method' || symbol.kind === 'function'),
    );
    const inClass = container ? methods.filter((symbol) => symbol.container === container) : [];
    const pool = inClass.length ? inClass : methods.filter((symbol) => symbol.kind === 'function');
    const hit = pickNamed(pool, index, usage.startIndex, null);
    if (hit && hit.nameStart !== usage.startIndex) return finishBinding(hit, path);
  }

  const remote = lookup(name).filter((symbol) => symbol.path !== path && isPublicSymbol(symbol));
  const remoteHit = pickCrossFile(remote, null);
  return remoteHit ? finishBinding(remoteHit, path) : null;
}

export function resolveDefinition(
  root: SynNode,
  index: number,
  path: string,
  local: SymbolInfo[],
  lookup: (name: string) => SymbolInfo[],
  hasPath: (path: string) => boolean,
): SymbolInfo | null {
  const hit = bindingAt(root, index, path, local, lookup);
  if (!hit) return null;
  return followImport(hit.symbol, local, lookup, hasPath, 0, new Set());
}

/** `import { foo }` — the local binding is the export name, so an in-file rename would desync it. */
function isBareImport(symbol: SymbolInfo): boolean {
  if (!symbol.importSource) return false;
  const exported = symbol.importExportName;
  if (!exported || exported === 'default') return false;
  return symbol.name === exported;
}

function declarationAt(local: SymbolInfo[], usage: SynNode, path: string): SymbolInfo | null {
  const hits = local.filter(
    (symbol) =>
      symbol.path === path && symbol.nameStart === usage.startIndex && symbol.nameEnd === usage.endIndex,
  );
  if (!hits.length) return null;
  return (
    hits.find((symbol) => symbol.kind === 'method' || symbol.kind === 'function' || symbol.kind === 'class') ??
    hits[0]
  );
}

function eachIdentifier(node: SynNode, visit: (ident: SynNode) => void): void {
  if (IDENT_TYPES.has(node.type)) {
    visit(node);
    return;
  }
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child) eachIdentifier(child, visit);
  }
}

function sameDeclaration(a: SymbolInfo, b: SymbolInfo): boolean {
  return a.path === b.path && a.nameStart === b.nameStart && a.nameEnd === b.nameEnd;
}

/**
 * Identifiers in this file that bind to the same declaration as `index`.
 * Does not follow imports: a bare named import or a definition in another file is `crossFile`.
 */
export function renameSpans(
  root: SynNode,
  index: number,
  path: string,
  local: SymbolInfo[],
  lookup: (name: string) => SymbolInfo[],
): RenameSpansResult | null {
  const usage = identifierAt(root, index);
  if (!usage) return null;
  const name = normalizeName(usage.text);
  if (!name || SKIP_NAMES.has(name) || name === '_') return null;

  const declared = declarationAt(local, usage, path);
  const hit = bindingAt(root, index, path, local, lookup);
  let target: SymbolInfo | null = null;
  if (declared && !isBareImport(declared)) {
    target = declared;
  } else if (hit && !hit.remote && !isBareImport(hit.symbol)) {
    target = hit.symbol;
  } else if ((declared && isBareImport(declared)) || (hit && (hit.remote || isBareImport(hit.symbol)))) {
    return { crossFile: true, name };
  } else {
    return null;
  }
  const symbol = target;

  const seen = new Set<string>();
  const spans: { from: number; to: number }[] = [];
  const add = (from: number, to: number) => {
    if (from >= to) return;
    const key = `${from}:${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    spans.push({ from, to });
  };
  add(symbol.nameStart, symbol.nameEnd);

  eachIdentifier(root, (node) => {
    if (normalizeName(node.text) !== symbol.name) return;
    if (node.startIndex === symbol.nameStart && node.endIndex === symbol.nameEnd) {
      add(node.startIndex, node.endIndex);
      return;
    }
    const bound = bindingAt(root, node.startIndex, path, local, lookup);
    if (!bound || bound.remote || isBareImport(bound.symbol)) return;
    if (sameDeclaration(bound.symbol, symbol)) add(node.startIndex, node.endIndex);
  });

  spans.sort((a, b) => a.from - b.from || a.to - b.to);
  return {
    name: symbol.name,
    kind: symbol.kind,
    spans,
    scope: { from: symbol.scopeStart, to: symbol.scopeEnd },
  };
}

function completionType(kind: SymbolKind): string {
  if (kind === 'method') return 'method';
  if (kind === 'class') return 'class';
  if (kind === 'type') return 'type';
  if (kind === 'function') return 'function';
  if (kind === 'property') return 'property';
  if (kind === 'constant') return 'constant';
  return 'variable';
}

export function getHumps(target: string): string[] {
  const clean = target.replace(/^[$_]+/, '');
  if (!clean) return [];
  const matches = clean.match(/[A-Z]?[a-z0-9]+|[A-Z]+(?![a-z])/g);
  if (!matches) return [];
  return matches.map((w) => w[0].toLowerCase());
}

export function matchCamelHump(query: string, target: string): boolean {
  const q = query.toLowerCase().replace(/^[$_]+/, '');
  if (q.length < 2) return false;
  const cleanTarget = target.replace(/^[$_]+/, '');
  if (cleanTarget.toLowerCase().startsWith(q)) return false;

  const humps = getHumps(target);
  if (humps.length < q.length) return false;

  let qi = 0;
  for (let hi = 0; hi < humps.length && qi < q.length; hi++) {
    if (humps[hi] === q[qi]) {
      qi++;
    }
  }
  return qi === q.length;
}

export function isBooleanNameOrType(name: string, typeAnnotation?: string): boolean {
  if (typeAnnotation) {
    const t = typeAnnotation.toLowerCase();
    if (t === 'bool' || t === 'boolean') return true;
  }
  const clean = name.replace(/^[$_]+/, '');
  const lower = clean.toLowerCase();
  if (lower === 'ok' || lower === 'flag') return true;
  return /^(is|has|can|should|allow|need)([A-Z_0-9]|$)/.test(clean);
}

function containsNode(container: SynNode, target: SynNode): boolean {
  return container.startIndex <= target.startIndex && target.endIndex <= container.endIndex;
}

export function isBoolContext(node: SynNode | null): boolean {
  let curr: SynNode | null = node;
  while (curr && curr.parent) {
    const p = curr.parent;
    if (
      p.type === 'if_statement' ||
      p.type === 'while_statement' ||
      p.type === 'do_statement'
    ) {
      const cond = p.childForFieldName('condition');
      if (cond && containsNode(cond, curr)) return true;
      if (!cond && p.namedChild(0) && containsNode(p.namedChild(0)!, curr)) return true;
    }
    if (p.type === 'parenthesized_expression') {
      const grand = p.parent;
      if (
        grand &&
        (grand.type === 'if_statement' ||
          grand.type === 'while_statement' ||
          grand.type === 'do_statement')
      ) {
        return true;
      }
    }
    if (p.type === 'ternary_expression' || p.type === 'conditional_expression') {
      const cond = p.childForFieldName('condition') ?? p.namedChild(0);
      if (cond && containsNode(cond, curr)) return true;
    }
    if (p.type === 'unary_expression') {
      const op = p.childForFieldName('operator')?.text ?? p.text;
      if (op.startsWith('!')) return true;
    }
    if (
      p.type === 'binary_expression' ||
      p.type === 'boolean_expression' ||
      p.type === 'logical_expression'
    ) {
      const op = p.childForFieldName('operator')?.text;
      if (op === '&&' || op === '||' || op === 'and' || op === 'or') return true;
      if (/&&|\|\||\band\b|\bor\b/.test(p.text)) return true;
    }
    curr = p;
  }
  return false;
}

function findDeepestNode(root: SynNode | null | undefined, pos: number): SynNode | null {
  if (!root) return null;
  const probe = pos > 0 ? pos - 1 : pos;
  if (typeof root.descendantForIndex === 'function') {
    const found = root.descendantForIndex(probe, probe);
    if (found) return found;
  }
  let curr: SynNode = root;
  while (true) {
    let next: SynNode | null = null;
    for (let i = 0; i < curr.namedChildCount; i++) {
      const ch = curr.namedChild(i);
      if (ch && ch.startIndex <= probe && probe <= ch.endIndex) {
        next = ch;
        break;
      }
    }
    if (!next) break;
    curr = next;
  }
  return curr;
}

export type DetectedContext =
  | {
      type: 'member';
      op: string;
      receiver: string;
      targetClass?: string | null;
      enclosingClass?: string | null;
    }
  | {
      type: 'import';
    }
  | {
      type: 'class_body';
      enclosingClass?: string | null;
    }
  | {
      type: 'normal';
      isBoolean: boolean;
      insideFunction: boolean;
      enclosingClass?: string | null;
    };

export function resolveReceiverType(
  receiver: string,
  local: SymbolInfo[],
  extras: SymbolInfo[],
  enclosingClass: string | null,
  index: number,
  lookupContainer?: (container: string) => SymbolInfo[],
): string | null {
  if (!receiver) return null;
  const parts = receiver.split(/->|\.|::/).filter(Boolean);
  if (!parts.length) return null;

  let currentType: string | null = null;
  const first = parts[0];
  const isThis = first === '$this' || first === 'this' || first === 'self' || first === 'static';
  if (isThis) {
    currentType = enclosingClass;
  } else {
    const norm = normalizeName(first);
    const sym =
      local.find(
        (s) =>
          (s.name === first || s.name === norm) &&
          s.scopeStart <= index &&
          index <= s.scopeEnd &&
          (s.kind === 'variable' || s.kind === 'parameter' || s.kind === 'property'),
      ) ??
      local.find(
        (s) =>
          (s.name === first || s.name === norm) &&
          s.scopeStart <= index &&
          (s.kind === 'variable' || s.kind === 'parameter' || s.kind === 'property'),
      ) ??
      local.find(
        (s) =>
          (s.name === first || s.name === norm) &&
          (s.kind === 'variable' || s.kind === 'parameter' || s.kind === 'property'),
      ) ??
      extras.find(
        (s) =>
          (s.name === first || s.name === norm) &&
          (s.kind === 'variable' || s.kind === 'parameter' || s.kind === 'property'),
      );

    if (sym?.typeAnnotation) {
      currentType = sym.typeAnnotation;
    } else {
      const isClass =
        local.some((s) => s.name === norm && (s.kind === 'class' || s.kind === 'type')) ||
        extras.some((s) => s.name === norm && (s.kind === 'class' || s.kind === 'type'));
      if (isClass) {
        currentType = norm;
      }
    }
  }

  for (let i = 1; i < parts.length && currentType; i++) {
    const partName = normalizeName(parts[i]);
    const parentType = currentType;
    let prop =
      local.find(
        (s) =>
          matchesClass(s.container, parentType) &&
          (s.name === partName || s.name.toLowerCase() === partName.toLowerCase()) &&
          (s.kind === 'property' || s.kind === 'method'),
      ) ??
      extras.find(
        (s) =>
          matchesClass(s.container, parentType) &&
          (s.name === partName || s.name.toLowerCase() === partName.toLowerCase()) &&
          (s.kind === 'property' || s.kind === 'method'),
      );
    if (!prop && lookupContainer) {
      const fromContainer = lookupContainer(parentType);
      prop = fromContainer.find(
        (s) =>
          matchesClass(s.container, parentType) &&
          (s.name === partName || s.name.toLowerCase() === partName.toLowerCase()) &&
          (s.kind === 'property' || s.kind === 'method'),
      );
    }
    if (prop?.typeAnnotation) {
      currentType = prop.typeAnnotation;
    } else {
      currentType = null;
    }
  }

  return currentType;
}

export function detectContext(
  index: number,
  local: SymbolInfo[],
  extras: SymbolInfo[],
  languageId: string,
  member?: MemberAccess,
  astRoot?: SynNode | null,
  lookupContainer?: (container: string) => SymbolInfo[],
): DetectedContext {
  const enclosingClass = containerAt(local, index);
  const deepest = findDeepestNode(astRoot, index);

  if (member) {
    const receiver = member.receiver ?? '';
    const targetClass = resolveReceiverType(receiver, local, extras, enclosingClass, index, lookupContainer);
    return {
      type: 'member',
      op: member.op,
      receiver,
      targetClass,
      enclosingClass,
    };
  }

  if (deepest) {
    let curr: SynNode | null = deepest;
    while (curr) {
      if (
        curr.type === 'import_statement' ||
        curr.type === 'import_declaration' ||
        curr.type === 'use_declaration' ||
        curr.type === 'namespace_use_clause' ||
        curr.type === 'package_clause'
      ) {
        return { type: 'import' };
      }

      const p: SynNode | null = curr.parent;
      if (
        p &&
        (p.type === 'member_expression' ||
          p.type === 'member_call_expression' ||
          p.type === 'scoped_call_expression' ||
          p.type === 'class_constant_access_expression' ||
          p.type === 'field_expression' ||
          p.type === 'scoped_identifier' ||
          p.type === 'attribute' ||
          p.type === 'selector_expression')
      ) {
        const obj =
          p.childForFieldName('object') ??
          p.childForFieldName('scope') ??
          p.childForFieldName('operand') ??
          p.namedChild(0);
        if (obj && obj !== curr && index >= obj.endIndex) {
          const receiver = obj.text;
          const targetClass = resolveReceiverType(receiver, local, extras, enclosingClass, index, lookupContainer);
          return {
            type: 'member',
            op: '.',
            receiver,
            targetClass,
            enclosingClass,
          };
        }
      }

      curr = p;
    }

    let inClassBody = false;
    let inMethod = false;
    curr = deepest;
    while (curr) {
      if (
        curr.type === 'method_declaration' ||
        curr.type === 'function_definition' ||
        curr.type === 'function_declaration' ||
        curr.type === 'arrow_function' ||
        curr.type === 'anonymous_function_creation_expression' ||
        curr.type === 'constructor_declaration'
      ) {
        inMethod = true;
      }
      if (
        curr.type === 'class_body' ||
        curr.type === 'declaration_list' ||
        curr.type === 'field_declaration_list' ||
        curr.type === 'class_declaration'
      ) {
        inClassBody = true;
      }
      curr = curr.parent;
    }

    if (inClassBody && !inMethod) {
      return { type: 'class_body', enclosingClass };
    }

    const isBool = isBoolContext(deepest);
    return {
      type: 'normal',
      isBoolean: isBool,
      insideFunction: inMethod,
      enclosingClass,
    };
  }

  return {
    type: 'normal',
    isBoolean: false,
    insideFunction: false,
    enclosingClass,
  };
}

export function completionsFor(
  index: number,
  prefix: string,
  local: SymbolInfo[],
  extras: SymbolInfo[],
  languageId: string,
  member?: MemberAccess,
  astRoot?: SynNode | null,
  recentNames?: Set<string>,
  lookupContainer?: (container: string) => SymbolInfo[],
): CompletionItem[] {
  const needle = prefix.toLowerCase();
  const detected = detectContext(index, local, extras, languageId, member, astRoot, lookupContainer);

  if (detected.type === 'member') {
    const items: CompletionItem[] = [];
    const seen = new Set<string>();

    const op = detected.op;
    const allowedKinds: Set<SymbolKind> =
      op === '::'
        ? new Set(['method', 'property', 'constant'])
        : new Set(['method', 'property']);

    const pool: SymbolInfo[] = [];
    for (const sym of local) {
      if (allowedKinds.has(sym.kind) && sym.container) {
        pool.push(sym);
      }
    }
    for (const sym of extras) {
      if (allowedKinds.has(sym.kind) && sym.container) {
        pool.push(sym);
      }
    }

    let candidates: SymbolInfo[];
    if (detected.targetClass) {
      candidates = pool.filter((s) => matchesClass(s.container, detected.targetClass!));
    } else {
      candidates = pool;
      const isSelfReceiver = !detected.receiver || /^(?:\$this|this|self|static)$/i.test(detected.receiver);
      if (!isSelfReceiver && detected.enclosingClass) {
        candidates = candidates.filter((s) => !matchesClass(s.container, detected.enclosingClass!));
      }
    }

    for (const sym of candidates) {
      if (seen.has(sym.name)) continue;
      const matchesPrefix = needle ? sym.name.toLowerCase().startsWith(needle) : true;
      const matchesHump = needle ? matchCamelHump(needle, sym.name) : false;
      if (needle && !matchesPrefix && !matchesHump) continue;

      let boost = 15;
      if (detected.targetClass && matchesClass(sym.container, detected.targetClass)) {
        boost = 35;
      } else {
        boost = 10;
      }
      if (matchesHump) boost += 12;
      if (recentNames?.has(sym.name)) boost += 5;

      items.push({
        label: sym.name,
        type: completionType(sym.kind),
        detail: sym.container,
        boost,
      });
      seen.add(sym.name);
      if (items.length >= 60) break;
    }

    items.sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0));
    return items;
  }

  if (detected.type === 'import') {
    const items: CompletionItem[] = [];
    const seen = new Set<string>();

    const pool: SymbolInfo[] = [];
    for (const sym of local) {
      if (sym.kind === 'class' || sym.kind === 'type') pool.push(sym);
    }
    for (const sym of extras) {
      if (sym.kind === 'class' || sym.kind === 'type') pool.push(sym);
    }

    for (const sym of pool) {
      if (seen.has(sym.name)) continue;
      const matchesPrefix = needle ? sym.name.toLowerCase().startsWith(needle) : true;
      const matchesHump = needle ? matchCamelHump(needle, sym.name) : false;
      if (needle && !matchesPrefix && !matchesHump) continue;

      let boost = 20;
      if (matchesHump) boost += 12;
      items.push({
        label: sym.name,
        type: completionType(sym.kind),
        detail: sym.container ?? sym.path,
        boost,
      });
      seen.add(sym.name);
      if (items.length >= 50) break;
    }

    const importKeywords = ['use', 'import', 'from', 'as'].filter((k) =>
      (KEYWORDS[languageId] ?? []).includes(k),
    );
    for (const kw of importKeywords) {
      if (seen.has(kw)) continue;
      if (needle && !kw.startsWith(needle)) continue;
      items.push({ label: kw, type: 'keyword', boost: 15 });
      seen.add(kw);
    }

    items.sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0));
    return items;
  }

  if (detected.type === 'class_body') {
    const items: CompletionItem[] = [];
    const seen = new Set<string>();

    const classKeywords = [
      'public',
      'private',
      'protected',
      'function',
      'fn',
      'def',
      'const',
      'var',
      'val',
      'readonly',
      'static',
      'abstract',
      'final',
      'override',
      'mut',
      'let',
    ].filter((k) => (KEYWORDS[languageId] ?? []).includes(k));

    for (const kw of classKeywords) {
      if (seen.has(kw)) continue;
      if (needle && !kw.startsWith(needle)) continue;
      items.push({ label: kw, type: 'keyword', boost: 10 });
      seen.add(kw);
    }

    for (const sym of local) {
      if (sym.kind === 'class' || sym.kind === 'type') {
        if (seen.has(sym.name)) continue;
        const matchesPrefix = needle ? sym.name.toLowerCase().startsWith(needle) : true;
        const matchesHump = needle ? matchCamelHump(needle, sym.name) : false;
        if (needle && !matchesPrefix && !matchesHump) continue;
        items.push({
          label: sym.name,
          type: completionType(sym.kind),
          detail: sym.container,
          boost: 5,
        });
        seen.add(sym.name);
        if (items.length >= 40) break;
      }
    }

    items.sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0));
    return items;
  }

  // Normal context
  const visible = local
    .filter((symbol) => symbol.scopeStart <= index && index <= symbol.scopeEnd && !symbol.importSource)
    .slice()
    .sort((a, b) => a.scopeEnd - a.scopeStart - (b.scopeEnd - b.scopeStart));

  const enclosingFn = visible.find((s) => s.kind === 'function' || s.kind === 'method');
  const byName = new Map<string, SymbolInfo>();
  for (const symbol of visible) {
    if (!byName.has(symbol.name)) byName.set(symbol.name, symbol);
  }

  const seen = new Set<string>();
  const projectNames = new Set<string>();
  for (const symbol of byName.values()) projectNames.add(symbol.name);
  for (const symbol of extras) projectNames.add(symbol.name);
  const items: CompletionItem[] = [];

  for (const symbol of byName.values()) {
    const matchesPrefix = needle ? symbol.name.toLowerCase().startsWith(needle) : true;
    const matchesHump = needle ? matchCamelHump(needle, symbol.name) : false;
    if (needle && !matchesPrefix && !matchesHump) continue;

    let boost = 10;
    if (symbol.kind === 'parameter') {
      boost = 25;
    } else if (symbol.kind === 'variable') {
      if (enclosingFn && symbol.scopeStart < enclosingFn.scopeStart) {
        boost = 20; // outer closure variable
      } else if (symbol.scopeEnd - symbol.scopeStart < 500) {
        boost = 30; // inner block / loop / if variable
      } else {
        boost = 28; // function level variable
      }
    } else if (symbol.kind === 'method' || symbol.kind === 'property') {
      if (detected.enclosingClass && symbol.container === detected.enclosingClass) {
        boost = 15;
      } else {
        boost = 5;
      }
    } else if (symbol.topLevel) {
      boost = 10;
    }

    if (detected.isBoolean && isBooleanNameOrType(symbol.name, symbol.typeAnnotation)) {
      boost += 15;
    }
    if (recentNames?.has(symbol.name)) {
      boost += 5;
    }
    if (matchesHump) {
      boost += 12;
    }

    items.push({
      label: symbol.name,
      type: completionType(symbol.kind),
      detail: symbol.container,
      boost,
    });
    seen.add(symbol.name);
    if (items.length >= 60) break;
  }

  let builtins = 0;
  for (const builtin of stdlibFor(languageId)) {
    if (items.length >= 80 || builtins >= 40) break;
    if (seen.has(builtin.name) || projectNames.has(builtin.name)) continue;
    const matchesPrefix = needle ? builtin.name.toLowerCase().startsWith(needle) : true;
    const matchesHump = needle ? matchCamelHump(needle, builtin.name) : false;
    if (needle && !matchesPrefix && !matchesHump) continue;
    if (builtin.name === prefix) continue;

    let boost = 2;
    if (matchesHump) boost += 12;
    if (recentNames?.has(builtin.name)) boost += 5;

    items.push({ label: builtin.name, type: builtin.type, boost });
    seen.add(builtin.name);
    builtins += 1;
  }

  const keywords = KEYWORDS[languageId] ?? [];
  const topLevelOnly = new Set(['namespace', 'package', 'import', 'export', 'use']);
  if (languageId === 'php' || languageId === 'go' || languageId === 'c') {
    topLevelOnly.add('class');
  }

  for (const keyword of keywords) {
    if (detected.insideFunction && topLevelOnly.has(keyword)) continue;
    if (needle && !keyword.startsWith(needle)) continue;
    if (keyword === prefix) continue;
    if (seen.has(keyword)) continue;
    items.push({ label: keyword, type: 'keyword', boost: 0 });
    seen.add(keyword);
  }

  for (const symbol of extras) {
    if (items.length >= 80) break;
    if (seen.has(symbol.name)) continue;
    const matchesPrefix = needle ? symbol.name.toLowerCase().startsWith(needle) : true;
    const matchesHump = needle ? matchCamelHump(needle, symbol.name) : false;
    if (needle && !matchesPrefix && !matchesHump) continue;

    let boost = -5;
    if (matchesHump) boost += 12;
    items.push({
      label: symbol.name,
      type: completionType(symbol.kind),
      detail: symbol.container ?? symbol.path,
      boost,
    });
    seen.add(symbol.name);
  }

  items.sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0));
  return items;
}

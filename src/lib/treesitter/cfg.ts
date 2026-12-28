import type { SynNode } from './symbols';

export type CfgNodeKind = 'start' | 'end' | 'stmt' | 'if' | 'loop' | 'return' | 'jump';

export type CfgNode = {
  id: string;
  kind: CfgNodeKind;
  label: string;
  startLine: number;
  endLine: number;
};

export type CfgEdge = {
  from: string;
  to: string;
  label?: string;
};

export type CfgGraph = {
  id: string;
  title: string;
  nodes: CfgNode[];
  edges: CfgEdge[];
};

export type CfgBuild = {
  graphs: CfgGraph[];
  truncated: boolean;
};

const MAX_NODES = 200;
const LABEL_MAX = 72;

const FUNCTION_TYPES = new Set([
  'function_declaration',
  'function_definition',
  'function_item',
  'method_definition',
  'method_declaration',
  'method',
  'arrow_function',
  'function',
  'generator_function_declaration',
  'constructor_declaration',
  'destructor_declaration',
  'anonymous_function_creation_expression',
  'lambda',
  'local_function_statement',
]);

const BLOCK_TYPES = new Set([
  'statement_block',
  'block',
  'compound_statement',
  'function_body',
  'body_statement',
  'declaration_list',
  'statement_list',
  'do_block',
  'then',
  'else',
]);

const IF_TYPES = new Set([
  'if_statement',
  'if_expression',
  'if',
  'unless',
  'conditional_statement',
]);

const ELIF_TYPES = new Set(['elif_clause', 'else_if_clause', 'elsif', 'elseif_statement']);

const ELSE_TYPES = new Set(['else_clause', 'else']);

const LOOP_TYPES = new Set([
  'for_statement',
  'for_in_statement',
  'for_of_statement',
  'for_expression',
  'while_statement',
  'while_expression',
  'do_statement',
  'loop_expression',
  'repeat_statement',
  'for_in',
  'while',
  'until',
]);

const SWITCH_TYPES = new Set([
  'switch_statement',
  'switch_expression',
  'match_expression',
  'match_statement',
  'expression_switch_statement',
  'type_switch_statement',
  'select_statement',
]);

const CASE_TYPES = new Set([
  'switch_case',
  'switch_default',
  'case_clause',
  'default_clause',
  'match_arm',
  'expression_case',
  'type_case',
  'communication_case',
  'when_entry',
]);

const RETURN_TYPES = new Set(['return_statement', 'return_expression', 'return']);
const THROW_TYPES = new Set(['throw_statement', 'throw_expression', 'raise_statement']);
const BREAK_TYPES = new Set(['break_statement', 'break_expression', 'break']);
const CONTINUE_TYPES = new Set(['continue_statement', 'continue_expression', 'continue', 'next']);

const SKIP_TYPES = new Set([
  'comment',
  'line_comment',
  'block_comment',
  'hash_comment',
  '{',
  '}',
  '(',
  ')',
  ';',
  ',',
]);

type Builder = {
  nodes: CfgNode[];
  edges: CfgEdge[];
  seq: number;
  truncated: boolean;
};

type Cursor = { ids: string[] };

function lineOf(node: SynNode): { startLine: number; endLine: number } {
  return { startLine: node.startPosition.row + 1, endLine: node.endPosition.row + 1 };
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return ' ';
  if (flat.length <= LABEL_MAX) return flat;
  return `${flat.slice(0, LABEL_MAX - 1)}…`;
}

function namedChildren(node: SynNode): SynNode[] {
  const out: SynNode[] = [];
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child && !SKIP_TYPES.has(child.type)) out.push(child);
  }
  return out;
}

function field(node: SynNode, ...names: string[]): SynNode | null {
  for (const name of names) {
    const child = node.childForFieldName(name);
    if (child) return child;
  }
  return null;
}

function addNode(b: Builder, kind: CfgNodeKind, label: string, node: SynNode | null): string | null {
  if (b.nodes.length >= MAX_NODES) {
    b.truncated = true;
    return null;
  }
  const id = `n${b.seq++}`;
  const lines = node ? lineOf(node) : { startLine: 1, endLine: 1 };
  b.nodes.push({ id, kind, label: clip(label), ...lines });
  return id;
}

function addEdge(b: Builder, from: string, to: string, label?: string) {
  b.edges.push(label ? { from, to, label } : { from, to });
}

function connect(b: Builder, from: Cursor, to: string, label?: string) {
  for (const id of from.ids) addEdge(b, id, to, label);
}

function functionName(node: SynNode): string {
  const name =
    field(node, 'name', 'declarator') ??
    namedChildren(node).find((child) => /identifier|name|constant/.test(child.type)) ??
    null;
  if (name) return clip(name.text);
  if (node.parent) {
    const parentName = field(node.parent, 'name');
    if (parentName) return clip(parentName.text);
  }
  return node.type;
}

function functionBody(node: SynNode): SynNode | null {
  return field(node, 'body') ?? namedChildren(node).find((child) => BLOCK_TYPES.has(child.type)) ?? null;
}

function overlaps(node: SynNode, from: number, to: number): boolean {
  return node.endIndex > from && node.startIndex < to;
}

function collectFunctions(root: SynNode, from: number | null, to: number | null): SynNode[] {
  const out: SynNode[] = [];
  const walk = (node: SynNode) => {
    if (FUNCTION_TYPES.has(node.type)) {
      if (from == null || to == null || overlaps(node, from, to)) out.push(node);
    }
    for (const child of namedChildren(node)) walk(child);
  };
  walk(root);
  return out;
}

function caseLabel(node: SynNode): string {
  if (node.type.includes('default')) return 'default';
  const value = field(node, 'value', 'pattern', 'condition', 'key') ?? namedChildren(node)[0];
  return value ? clip(value.text) : node.type;
}

function caseBody(node: SynNode): SynNode[] {
  const body = field(node, 'body', 'consequence');
  if (body) return BLOCK_TYPES.has(body.type) ? namedChildren(body) : [body];
  return namedChildren(node).filter((child) => child !== field(node, 'value', 'pattern', 'condition', 'key'));
}

function emitStmt(b: Builder, node: SynNode, incoming: Cursor, edgeLabel?: string): Cursor {
  if (b.truncated) return incoming;
  const id = addNode(b, 'stmt', node.text, node);
  if (!id) return incoming;
  connect(b, incoming, id, edgeLabel);
  return { ids: [id] };
}

function emitReturn(b: Builder, node: SynNode, incoming: Cursor, endId: string, edgeLabel?: string): Cursor {
  const id = addNode(b, 'return', node.text, node);
  if (!id) return incoming;
  connect(b, incoming, id, edgeLabel);
  addEdge(b, id, endId);
  return { ids: [] };
}

function emitJump(
  b: Builder,
  node: SynNode,
  incoming: Cursor,
  target: string,
  label: string,
  edgeLabel?: string,
): Cursor {
  const id = addNode(b, 'jump', label, node);
  if (!id) return incoming;
  connect(b, incoming, id, edgeLabel);
  addEdge(b, id, target);
  return { ids: [] };
}

function emitIf(
  b: Builder,
  node: SynNode,
  incoming: Cursor,
  loopHead: string | null,
  endId: string,
  edgeLabel?: string,
): Cursor {
  const cond = field(node, 'condition', 'predicate') ?? namedChildren(node)[0] ?? node;
  const id = addNode(b, 'if', cond.text, node);
  if (!id) return incoming;
  connect(b, incoming, id, edgeLabel);

  const consequence =
    field(node, 'consequence', 'body', 'then') ??
    namedChildren(node).find((child) => child !== cond && !ELSE_TYPES.has(child.type) && !ELIF_TYPES.has(child.type));
  const alternative =
    field(node, 'alternative', 'else') ??
    namedChildren(node).find((child) => ELSE_TYPES.has(child.type) || ELIF_TYPES.has(child.type) || IF_TYPES.has(child.type));

  let yes: Cursor = { ids: [id] };
  if (consequence) yes = emitNode(b, consequence, { ids: [id] }, loopHead, endId, 'yes');
  else addEdge(b, id, endId, 'yes');

  let no: Cursor;
  if (alternative) {
    if (ELSE_TYPES.has(alternative.type) || ELIF_TYPES.has(alternative.type)) {
      const inner = namedChildren(alternative);
      no = emitList(b, inner, { ids: [id] }, loopHead, endId, 'no');
    } else {
      no = emitNode(b, alternative, { ids: [id] }, loopHead, endId, 'no');
    }
  } else {
    no = { ids: [id] };
    // The "no" edge is attached when the next statement consumes incoming ids.
    // Keep the if node as a pending predecessor with a no-label via a join later.
    return { ids: [...yes.ids, id] };
  }
  return { ids: [...yes.ids, ...no.ids] };
}

function emitLoop(b: Builder, node: SynNode, incoming: Cursor, endId: string, edgeLabel?: string): Cursor {
  const cond = field(node, 'condition', 'predicate', 'right', 'value');
  const body = field(node, 'body') ?? namedChildren(node).find((child) => BLOCK_TYPES.has(child.type));
  const head = addNode(b, 'loop', cond?.text ?? node.type, node);
  if (!head) return incoming;
  connect(b, incoming, head, edgeLabel);
  let afterBody: Cursor = { ids: [head] };
  if (body) afterBody = emitNode(b, body, { ids: [head] }, head, endId, 'loop');
  for (const id of afterBody.ids) addEdge(b, id, head);
  const exit = addNode(b, 'stmt', 'end loop', node);
  if (!exit) return { ids: [] };
  addEdge(b, head, exit, 'exit');
  return { ids: [exit] };
}

function emitSwitch(
  b: Builder,
  node: SynNode,
  incoming: Cursor,
  loopHead: string | null,
  endId: string,
  edgeLabel?: string,
): Cursor {
  const value = field(node, 'value', 'condition', 'subject') ?? namedChildren(node)[0] ?? node;
  const id = addNode(b, 'if', value.text, node);
  if (!id) return incoming;
  connect(b, incoming, id, edgeLabel);
  const body = field(node, 'body') ?? node;
  const cases = namedChildren(body).filter((child) => CASE_TYPES.has(child.type));
  if (!cases.length) {
    return emitList(b, namedChildren(body).filter((child) => child !== value), { ids: [id] }, loopHead, endId);
  }
  const exits: string[] = [];
  let sawDefault = false;
  for (const clause of cases) {
    if (clause.type.includes('default')) sawDefault = true;
    const after = emitList(b, caseBody(clause), { ids: [id] }, loopHead, endId, caseLabel(clause));
    exits.push(...after.ids);
  }
  if (!sawDefault) exits.push(id);
  return { ids: exits };
}

function emitList(
  b: Builder,
  nodes: SynNode[],
  incoming: Cursor,
  loopHead: string | null,
  endId: string,
  firstLabel?: string,
): Cursor {
  let cur = incoming;
  let label = firstLabel;
  for (const node of nodes) {
    if (b.truncated) break;
    const next = emitNode(b, node, cur, loopHead, endId, label);
    label = undefined;
    cur = next;
  }
  return cur;
}

function emitNode(
  b: Builder,
  node: SynNode,
  incoming: Cursor,
  loopHead: string | null,
  endId: string,
  edgeLabel?: string,
): Cursor {
  if (SKIP_TYPES.has(node.type) || b.truncated) return incoming;
  if (FUNCTION_TYPES.has(node.type) && incoming.ids.length) {
    // Nested functions are separate graphs; skip their bodies here.
    return incoming;
  }
  if (BLOCK_TYPES.has(node.type) || node.type === 'program' || node.type === 'source_file' || node.type === 'module') {
    return emitList(b, namedChildren(node), incoming, loopHead, endId, edgeLabel);
  }
  if (IF_TYPES.has(node.type)) return emitIf(b, node, incoming, loopHead, endId, edgeLabel);
  if (LOOP_TYPES.has(node.type)) return emitLoop(b, node, incoming, endId, edgeLabel);
  if (SWITCH_TYPES.has(node.type)) return emitSwitch(b, node, incoming, loopHead, endId, edgeLabel);
  if (RETURN_TYPES.has(node.type) || THROW_TYPES.has(node.type)) {
    return emitReturn(b, node, incoming, endId, edgeLabel);
  }
  if (BREAK_TYPES.has(node.type)) return emitJump(b, node, incoming, endId, 'break', edgeLabel);
  if (CONTINUE_TYPES.has(node.type) && loopHead) {
    return emitJump(b, node, incoming, loopHead, 'continue', edgeLabel);
  }
  return emitStmt(b, node, incoming, edgeLabel);
}

function buildGraph(id: string, title: string, body: SynNode, startNode: SynNode): CfgGraph {
  const b: Builder = { nodes: [], edges: [], seq: 0, truncated: false };
  const start = addNode(b, 'start', title, startNode) ?? 'n0';
  const end = addNode(b, 'end', 'end', startNode) ?? 'n1';
  const after = BLOCK_TYPES.has(body.type)
    ? emitList(b, namedChildren(body), { ids: [start] }, null, end)
    : emitNode(b, body, { ids: [start] }, null, end);
  for (const tail of after.ids) addEdge(b, tail, end);
  return { id, title, nodes: b.nodes, edges: b.edges };
}

function selectionBody(root: SynNode, from: number, to: number): SynNode {
  let node = root;
  if (typeof root.descendantForIndex === 'function') {
    node = root.descendantForIndex(from, Math.max(from, to - 1)) ?? root;
  }
  while (node.parent && node.startIndex >= from && node.endIndex <= to) {
    const parent = node.parent;
    if (parent.startIndex < from || parent.endIndex > to) break;
    node = parent;
  }
  return node;
}

/** Build control-flow graphs for a file or a selected character range. */
export function buildControlFlow(
  root: SynNode,
  range?: { from: number; to: number } | null,
): CfgBuild {
  const from = range ? Math.min(range.from, range.to) : null;
  const to = range ? Math.max(range.from, range.to) : null;
  const functions = collectFunctions(root, from, to);
  const graphs: CfgGraph[] = [];
  let truncated = false;
  let used = 0;

  const push = (graph: CfgGraph) => {
    used += graph.nodes.length;
    if (used > MAX_NODES) truncated = true;
    graphs.push(graph);
  };

  if (from != null && to != null && to > from) {
    const contained = functions.filter((fn) => fn.startIndex >= from && fn.endIndex <= to);
    if (contained.length) {
      contained.forEach((fn, index) => {
        const body = functionBody(fn) ?? fn;
        push(buildGraph(`g${index}`, functionName(fn), body, fn));
      });
    } else {
      const body = selectionBody(root, from, to);
      push(buildGraph('g0', 'selection', body, body));
    }
  } else if (functions.length) {
    functions.forEach((fn, index) => {
      const body = functionBody(fn) ?? fn;
      push(buildGraph(`g${index}`, functionName(fn), body, fn));
    });
  } else {
    push(buildGraph('g0', 'file', root, root));
  }

  if (graphs.some((graph) => graph.nodes.length >= MAX_NODES)) truncated = true;
  return { graphs, truncated };
}

import { syntaxTree } from '@codemirror/language';
import { tr } from '../i18n';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

export { HTTP_MENTION_MAX_CHARS, HTTP_MENTION_PATH, httpChatMention } from './response-mention';

const LEAVES = new Set(['String', 'Number', 'True', 'False', 'Null']);
const CONTAINERS = new Set(['Object', 'Array']);

export type JsonHit = {
  /** Logical line under the click, including its indent. */
  line: string;
  /** Property name without quotes, or null when the click is not on a property. */
  key: string | null;
  /** Value under the click. Strings are decoded. Null when there is no JSON value. */
  value: string | null;
};

export type ResponseMenuEntry = {
  id: 'add-chat' | 'copy' | 'copy-line' | 'copy-value' | 'copy-key';
  label: string;
  disabled: boolean;
  /** Text the action uses. Null when the item has nothing to act on. */
  text: string | null;
};

/**
 * Key, value and line at a position in a JSON document.
 * A click in the indent of a line belongs to the token that line starts with.
 */
export function jsonTargetAt(state: EditorState, pos: number): JsonHit {
  const doc = state.doc;
  const clamped = Math.max(0, Math.min(pos, doc.length));
  const line = doc.lineAt(Math.min(clamped, Math.max(0, doc.length)));
  const lineText = line.text;
  if (line.from === line.to) return { line: lineText, key: null, value: null };

  const tree = syntaxTree(state);
  const indent = /^[ \t]*/.exec(lineText)?.[0].length ?? 0;
  const contentFrom = line.from + indent;
  const probes: number[] = [];
  if (clamped <= contentFrom && contentFrom < line.to) probes.push(contentFrom);
  const inside = Math.max(line.from, Math.min(clamped, line.to - 1));
  if (!probes.includes(inside)) probes.push(inside);

  let best: { key: SyntaxNode | null; value: SyntaxNode | null; rank: number } | null = null;
  for (const probe of probes) {
    for (const side of [1, -1] as const) {
      const hit = nodesOf(tree.resolveInner(probe, side));
      const rank = rankHit(hit, probe);
      if (!best || rank > best.rank) best = { key: hit.key, value: hit.value, rank };
    }
  }

  return {
    line: lineText,
    key: best?.key ? decodeJsonString(state.sliceDoc(best.key.from, best.key.to)) : null,
    value: best?.value ? formatValue(state, best.value) : null,
  };
}

/** Context-menu rows for the pretty response. JSON rows appear only when the body is JSON. */
export function responseMenuEntries(input: {
  asJson: boolean;
  docText: string;
  selection: string;
  hit: JsonHit | null;
}): ResponseMenuEntry[] {
  const hasSelection = input.selection.length > 0;
  const chatText = hasSelection ? input.selection : input.docText;
  const entries: ResponseMenuEntry[] = [
    {
      id: 'add-chat',
      label: tr('modules.common.addToChat'),
      disabled: chatText.length === 0,
      text: chatText.length > 0 ? chatText : null,
    },
    {
      id: 'copy',
      label: tr('modules.common.copy'),
      disabled: !hasSelection,
      text: hasSelection ? input.selection : null,
    },
  ];
  if (!input.asJson) return entries;

  const hit = input.hit;
  entries.push(
    {
      id: 'copy-line',
      label: tr('modules.http.copyLine'),
      disabled: hit == null,
      text: hit ? hit.line : null,
    },
    {
      id: 'copy-value',
      label: tr('modules.http.copyValue'),
      disabled: hit?.value == null,
      text: hit?.value ?? null,
    },
    {
      id: 'copy-key',
      label: tr('modules.http.copyKey'),
      disabled: hit?.key == null,
      text: hit?.key ?? null,
    },
  );
  return entries;
}

function formatValue(state: EditorState, node: SyntaxNode): string {
  const raw = state.sliceDoc(node.from, node.to);
  if (node.name === 'String') return decodeJsonString(raw);
  return raw;
}

function decodeJsonString(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'string' ? parsed : raw;
  } catch {
    return raw;
  }
}

function nodesOf(start: SyntaxNode): { key: SyntaxNode | null; value: SyntaxNode | null } {
  for (let n: SyntaxNode | null = start; n; n = n.parent) {
    if (n.name === 'PropertyName' && n.parent?.name === 'Property') {
      return { key: n, value: valueChild(n.parent) };
    }
    if (n.name === 'Property') {
      return { key: childNamed(n, 'PropertyName'), value: valueChild(n) };
    }
    if (LEAVES.has(n.name)) {
      const key = n.parent?.name === 'Property' ? childNamed(n.parent, 'PropertyName') : null;
      return { key, value: n };
    }
    if (CONTAINERS.has(n.name)) {
      const key = n.parent?.name === 'Property' ? childNamed(n.parent, 'PropertyName') : null;
      return { key, value: n };
    }
  }
  return { key: null, value: null };
}

function childNamed(node: SyntaxNode, name: string): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) return child;
  }
  return null;
}

function valueChild(property: SyntaxNode): SyntaxNode | null {
  for (let child = property.firstChild; child; child = child.nextSibling) {
    if (LEAVES.has(child.name) || CONTAINERS.has(child.name)) return child;
  }
  return null;
}

function rankHit(hit: { key: SyntaxNode | null; value: SyntaxNode | null }, pos: number): number {
  const valueCovers = !!hit.value && hit.value.from <= pos && pos <= hit.value.to;
  const keyCovers = !!hit.key && hit.key.from <= pos && pos <= hit.key.to;
  if (valueCovers && hit.value && LEAVES.has(hit.value.name)) return 5;
  if (keyCovers) return 4;
  if (valueCovers) return 3;
  if (hit.key || hit.value) return 1;
  return 0;
}

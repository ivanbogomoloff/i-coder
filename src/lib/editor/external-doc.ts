import { Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/**
 * Replace the editor document from an external read.
 * Shared prefix and suffix stay in place so the caret survives, and the
 * transaction is remote so it does not enter local undo.
 * Returns false when the document already matches.
 */
export function dispatchExternalDocument(view: EditorView, content: string): boolean {
  const current = view.state.doc.toString();
  if (current === content) return false;

  let prefix = 0;
  const minLen = Math.min(current.length, content.length);
  while (prefix < minLen && current[prefix] === content[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    current[current.length - 1 - suffix] === content[content.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const from = prefix;
  const to = current.length - suffix;
  const insert = content.slice(prefix, content.length - suffix);

  const sel = view.state.selection.main;
  const max = content.length;
  let anchor = sel.anchor;
  let head = sel.head;
  if (anchor >= to) anchor = from + insert.length + (anchor - to);
  else if (anchor > from) anchor = from + Math.min(insert.length, anchor - from);
  if (head >= to) head = from + insert.length + (head - to);
  else if (head > from) head = from + Math.min(insert.length, head - from);
  anchor = Math.min(Math.max(0, anchor), max);
  head = Math.min(Math.max(0, head), max);

  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor, head },
    annotations: Transaction.remote.of(true),
  });
  return true;
}

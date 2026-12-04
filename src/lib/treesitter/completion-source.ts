import {
  type Completion,
  type CompletionSource,
  insertCompletionText,
  pickedCompletion,
  snippet,
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { isLspActiveFor } from '../lsp/session';
import { completionSpan, parseMember } from './completion-span';
import { getCompletions } from './service';
import type { CompletionItem } from './types';

function applyCallable(label: string): NonNullable<Completion['apply']> {
  const withParens = snippet(`${label}(\${})`);
  return (view, completion, from, to) => {
    if (view.state.sliceDoc(to, to + 1) === '(') {
      view.dispatch({
        ...insertCompletionText(view.state, label, from, to),
        annotations: pickedCompletion.of(completion),
      });
      return;
    }
    withParens(view, completion, from, to);
  };
}

export function completionOption(item: CompletionItem): Completion {
  const option: Completion = {
    label: item.label,
    type: item.type,
    detail: item.detail,
    boost: item.boost,
  };
  if (item.type === 'function' || item.type === 'method') option.apply = applyCallable(item.label);
  return option;
}

const sources = new Map<string, CompletionSource>();

export function treeSitterCompletionFor(path: string): CompletionSource {
  const cached = sources.get(path);
  if (cached) return cached;
  const source: CompletionSource = async (context) => {
    // A running language server answers completion itself (`serverCompletionSource`); avoid duplicates.
    if (isLspActiveFor(path)) return null;
    const node = syntaxTree(context.state).resolveInner(context.pos, -1);
    if (/string|comment/i.test(node.name)) return null;

    const docBefore = context.state.sliceDoc(Math.max(0, context.pos - 120), context.pos);
    const member = parseMember(docBefore, context.pos);
    let span: { from: number; prefix: string; member?: { op: '->' | '.' | '::'; receiver: string | null } };

    if (member) {
      span = {
        from: member.from,
        prefix: member.prefix,
        member: { op: member.op, receiver: member.receiver },
      };
    } else {
      const match = context.matchBefore(/[\w$]+/);
      if (!match && !context.explicit) return null;
      const raw = match?.text ?? '';
      span = completionSpan(match?.from ?? context.pos, raw);
      if (!span.prefix && !context.explicit && !raw.startsWith('$')) return null;
    }

    const items = await getCompletions(path, context.pos, span.prefix, span.member);
    if (context.aborted || !items.length) return null;
    return {
      from: span.from,
      options: items.map(completionOption),
      validFor: /^[\w$]*$/,
    };
  };
  sources.set(path, source);
  return source;
}

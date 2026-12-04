import {
  snippet,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  insertCompletionText,
} from '@codemirror/autocomplete';
import { LSPPlugin } from '@codemirror/lsp-client';
import { type ChangeDesc, type ChangeSpec, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

type LspPosition = { line: number; character: number };
type LspRange = { start: LspPosition; end: LspPosition };
type LspTextEdit = { range: LspRange; newText: string };
type LspInsertReplaceEdit = { insert: LspRange; replace: LspRange; newText: string };
type LspEdit = LspTextEdit | LspInsertReplaceEdit;

type LspCompletionItem = {
  label: string;
  kind?: number;
  detail?: string;
  labelDetails?: { detail?: string; description?: string };
  documentation?: string | { kind?: string; value: string };
  sortText?: string;
  filterText?: string;
  insertText?: string;
  insertTextFormat?: number;
  textEdit?: LspEdit;
  textEditText?: string;
  additionalTextEdits?: LspTextEdit[];
  commitCharacters?: string[];
};

type LspCompletionList = {
  isIncomplete?: boolean;
  items: LspCompletionItem[];
  itemDefaults?: {
    commitCharacters?: string[];
    insertTextFormat?: number;
    editRange?: LspRange | { insert: LspRange; replace: LspRange };
  };
};

type MappedEdit = { from: number; to: number; text: string };
type ExtraEdits = { index: number; edits: readonly MappedEdit[]; text: string };

/**
 * Grey text beside a completion label.
 * Intelephense puts the namespace in `labelDetails.description`, not `detail`.
 */
export function completionDetail(item: {
  detail?: string;
  labelDetails?: { description?: string };
}): string | undefined {
  const path = item.labelDetails?.description?.trim();
  if (path) return path;
  const detail = item.detail?.trim();
  return detail || undefined;
}

/** Language-server completions. Same behaviour as `@codemirror/lsp-client`, plus the class path. */
export const serverCompletionSource: CompletionSource = (context) => {
  const plugin = context.view && LSPPlugin.get(context.view);
  if (!plugin) return null;
  const triggerChar = context.state.sliceDoc(context.pos - 1, context.pos);
  const triggerReason = context.explicit ? 'invoked' : shouldTriggerCompletion(plugin, triggerChar);
  if (!triggerReason) return null;
  const completionContext =
    triggerReason === 'triggerCharacter'
      ? { triggerKind: 2 as const, triggerCharacter: triggerChar }
      : { triggerKind: 1 as const };
  return getCompletions(plugin, context.pos, completionContext, context).then(
    (result) => {
      if (!result) return null;
      const list: LspCompletionList = Array.isArray(result) ? { items: result } : result;
      const { from, to } = completionResultRange(context, list);
      const defaultCommitChars = list.itemDefaults?.commitCharacters;
      const extraEdits: ExtraEdits[] = [];
      return {
        from,
        to,
        options: list.items.map((item, index) => {
          const text = item.textEdit?.newText || item.textEditText || item.insertText || item.label;
          const option: Completion = {
            label: item.filterText || item.label,
            displayLabel: item.label,
            type: item.kind != null ? kindToType[item.kind] : undefined,
          };
          const insertTextFormat = item.insertTextFormat ?? list.itemDefaults?.insertTextFormat;
          if (item.commitCharacters && item.commitCharacters !== defaultCommitChars) {
            option.commitCharacters = item.commitCharacters;
          }
          const detail = completionDetail(item);
          if (detail) option.detail = detail;
          if (item.sortText) option.sortText = item.sortText;
          if (insertTextFormat === 2) {
            option.apply = (view, completion, start, end) => snippet(lspToSnippet(text))(view, completion, start, end);
          } else if (item.additionalTextEdits) {
            const edits: MappedEdit[] = [];
            for (const edit of item.additionalTextEdits) {
              const editFrom = fromPositionChecked(context.state.doc, edit.range.start);
              const editTo = fromPositionChecked(context.state.doc, edit.range.end);
              if (editFrom != null && editTo != null) edits.push({ from: editFrom, to: editTo, text: edit.newText });
            }
            extraEdits.push({ index, text, edits });
            option.apply = applyEdits(edits, text, null);
          } else if (option.label !== text) {
            option.apply = text;
          }
          if (item.documentation) option.info = () => renderDocInfo(plugin, item.documentation!);
          return option;
        }),
        commitCharacters: defaultCommitChars,
        validFor: list.isIncomplete ? undefined : prefixRegexp(list.items),
        map: extraEdits.length ? resultMapper(null, extraEdits) : undefined,
      };
    },
    (err: unknown) => {
      if (err && typeof err === 'object' && (err as { code?: unknown }).code === -32800) return null;
      throw err;
    },
  );
};

function getCompletions(
  plugin: LSPPlugin,
  pos: number,
  context: { triggerKind: 1 | 2; triggerCharacter?: string },
  abort?: CompletionContext,
): Promise<LspCompletionItem[] | LspCompletionList | null> {
  const caps = plugin.client.serverCapabilities;
  if (caps && !caps.completionProvider) return Promise.resolve(null);
  plugin.client.sync();
  const params = {
    position: plugin.toPosition(pos),
    textDocument: { uri: plugin.uri },
    context,
  };
  abort?.addEventListener('abort', () => plugin.client.cancelRequest(params));
  return plugin.client.request<typeof params, LspCompletionItem[] | LspCompletionList | null>(
    'textDocument/completion',
    params,
  );
}

function prefixRegexp(items: readonly LspCompletionItem[]): RegExp {
  if (!items.length) return /^\w*$/;
  const step = Math.ceil(items.length / 50);
  const prefixes: string[] = [];
  for (let i = 0; i < items.length; i += step) {
    const item = items[i];
    const text = item?.textEdit?.newText || item?.textEditText || item?.insertText || item?.label || '';
    if (!/^\w/.test(text)) {
      const prefix = /^[^\w]*/.exec(text)?.[0] ?? '';
      if (prefix && !prefixes.includes(prefix)) prefixes.push(prefix);
    }
  }
  if (!prefixes.length) return /^\w*$/;
  const escaped = prefixes.map((prefix) => prefix.replace(/[^\w\s]/g, '\\$&')).join('|');
  return new RegExp(`^(?:${escaped})?\\w*$`);
}

function shouldTriggerCompletion(plugin: LSPPlugin, character: string): 'identifier' | 'triggerCharacter' | null {
  const triggers = plugin.client.serverCapabilities?.completionProvider?.triggerCharacters;
  if (triggers && triggers.indexOf(character) > -1) return 'triggerCharacter';
  if (/[a-zA-Z_]/.test(character)) return 'identifier';
  return null;
}

function resultMapper(changes: ChangeDesc | null, extraEdits: ExtraEdits[]) {
  return (result: CompletionResult, newChanges: ChangeDesc): CompletionResult => {
    const next = changes ? changes.composeDesc(newChanges) : newChanges;
    const options = result.options.slice();
    for (const { index, edits, text } of extraEdits) {
      const current = options[index];
      if (current) options[index] = { ...current, apply: applyEdits(edits, text, next) };
    }
    return { ...result, options, map: resultMapper(next, extraEdits) };
  };
}

function applyEdits(edits: readonly MappedEdit[], text: string, mapped: ChangeDesc | null) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    const base = insertCompletionText(view.state, text, from, to);
    const changes: ChangeSpec[] = [];
    for (const edit of edits) {
      let editFrom = edit.from;
      let editTo = edit.to;
      if (mapped) {
        if (mapped.touchesRange(editFrom, editTo)) continue;
        const len = editTo - editFrom;
        editFrom = mapped.mapPos(editFrom, 1);
        editTo = editFrom + len;
      }
      changes.push({ from: editFrom, to: editTo, insert: edit.text });
    }
    view.dispatch(base, { changes });
  };
}

function completionResultRange(cx: CompletionContext, result: LspCompletionList): { from: number; to: number } {
  const item0 = result.items[0];
  if (!item0) return { from: cx.pos, to: cx.pos };
  const defaultRange = result.itemDefaults?.editRange;
  const range = defaultRange
    ? 'insert' in defaultRange
      ? defaultRange.insert
      : defaultRange
    : item0.textEdit
      ? 'range' in item0.textEdit
        ? item0.textEdit.range
        : item0.textEdit.insert
      : null;
  if (!range) return cx.state.wordAt(cx.pos) ?? { from: cx.pos, to: cx.pos };
  const line = cx.state.doc.lineAt(cx.pos);
  return { from: line.from + range.start.character, to: line.from + range.end.character };
}

function renderDocInfo(plugin: LSPPlugin, doc: string | { kind?: string; value: string }): HTMLElement {
  const elt = document.createElement('div');
  elt.className = 'cm-lsp-documentation cm-lsp-completion-documentation';
  elt.innerHTML = plugin.docToHTML(doc as Parameters<LSPPlugin['docToHTML']>[0]);
  return elt;
}

function fromPositionChecked(doc: Text, pos: LspPosition): number | null {
  if (pos.line < 0 || pos.line >= doc.lines) return null;
  const line = doc.line(pos.line + 1);
  if (pos.character < 0 || pos.character > line.length) return null;
  return line.from + pos.character;
}

function lspToSnippet(text: string): string {
  return text.replace(/\\([$}\\])|\$(\d+)/g, (_match, escaped: string | undefined, field: string | undefined) =>
    escaped || `\${${field}}`,
  );
}

const kindToType: Record<number, string> = {
  1: 'text',
  2: 'method',
  3: 'function',
  4: 'class',
  5: 'property',
  6: 'variable',
  7: 'class',
  8: 'interface',
  9: 'namespace',
  10: 'property',
  11: 'keyword',
  12: 'constant',
  13: 'constant',
  14: 'keyword',
  16: 'constant',
  20: 'constant',
  21: 'constant',
  22: 'class',
  25: 'type',
};

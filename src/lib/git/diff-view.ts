import {
  getChunks,
  MergeView,
  mergeViewSiblings,
  uncollapseUnchanged,
  unifiedMergeView,
} from '@codemirror/merge';
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  searchKeymap,
  searchPanelOpen,
  SearchQuery,
  setSearchQuery,
} from '@codemirror/search';
import { EditorState, Prec, RangeSetBuilder, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  lineNumbers,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { langFor } from '../editor/languages';
import { reviewExtension } from './review-gutter';
import { findWidget } from '../editor/find-widget';
import { layoutIndependentKeymap } from '../editor/layout-independent-keymap';
import { physicalModHandlers } from '../editor/physical-mod';
import { normalizeEditorTheme, themeExtension, type EditorThemeId } from '../editor/themes';
import type { DiffViewMode } from '../types';

export type DiffViewInput = {
  path: string;
  before: string;
  after: string;
  mode: DiffViewMode;
  theme: EditorThemeId;
  /** Line comments. Only the compare tab turns this on. */
  review?: boolean;
};

const COLLAPSE = { margin: 3, minSize: 4 };

type DiffRole = 'a' | 'b' | 'inline';

type DiffEntry = {
  view: EditorView;
  role: DiffRole;
};

const registry = new Set<DiffEntry>();
let findListenerBound = false;
const findFallbacks = new Set<() => boolean>();
const compareFindOpeners = new Set<(seed: string) => boolean>();

/** Когда на вкладке сравнения нет раскрытого diff — раскрыть файл и открыть поиск. */
export function addDiffFindFallback(fn: () => boolean): () => void {
  findFallbacks.add(fn);
  bindFindListener();
  return () => {
    findFallbacks.delete(fn);
    unbindFindListenerIfIdle();
  };
}

/** Mod-F на вкладке сравнения: одна панель на весь таб, не поиск CodeMirror. */
export function addCompareFindOpener(fn: (seed: string) => boolean): () => void {
  compareFindOpeners.add(fn);
  bindFindListener();
  return () => {
    compareFindOpeners.delete(fn);
    unbindFindListenerIfIdle();
  };
}

/**
 * Только чтение. Выделение ЛКМ — нативное; CodeMirror не должен ни фокусировать
 * contentDOM, ни синхронизировать DOM-выделение со своей моделью.
 */
const diffSelectTheme = Prec.highest(
  EditorView.theme({
    '&.cm-editor .cm-content, &.cm-editor .cm-line': {
      userSelect: 'text',
      WebkitUserSelect: 'text',
    },
    // Выше, чем у visibleShiftedGlyphs (.cm-editor .cm-line::selection, прозрачный).
    '&.cm-editor .cm-content .cm-line::selection, &.cm-editor .cm-content .cm-line ::selection, &.cm-editor .cm-content ::selection, &.cm-editor .cm-deletedChunk ::selection':
      {
        backgroundColor: 'Highlight !important',
        color: 'inherit !important',
      },
  }),
);

/** Как в @codemirror/merge: позиция в соседнем документе по чанкам. */
function mapMergePos(pos: number, view: EditorView): number {
  const info = getChunks(view.state);
  if (!info?.side) return pos;
  const isA = info.side === 'a';
  let startOur = 0;
  let startOther = 0;
  for (let i = 0; ; i++) {
    const next = i < info.chunks.length ? info.chunks[i] : null;
    if (!next || (isA ? next.fromA : next.fromB) >= pos) {
      return startOther + (pos - startOur);
    }
    [startOur, startOther] = isA ? [next.toA, next.toB] : [next.toB, next.toA];
  }
}

function collapsedBlockStarts(view: EditorView, from: number, to: number): number[] {
  const starts: number[] = [];
  for (const set of view.state.facet(EditorView.decorations)) {
    const deco = typeof set === 'function' ? set(view) : set;
    deco.between(from, to, (decoFrom, _decoTo, value) => {
      if (value.spec.block && value.spec.widget) starts.push(decoFrom);
    });
  }
  return starts;
}

function uncollapseTouching(view: EditorView, from: number, to: number) {
  const starts = collapsedBlockStarts(view, from, to);
  if (!starts.length) return;
  view.dispatch({ effects: starts.map((pos) => uncollapseUnchanged.of(pos)) });
  const siblings = mergeViewSiblings(view);
  if (!siblings) return;
  const other = siblings.a === view ? siblings.b : siblings.a;
  const mapped = starts.map((pos) => uncollapseUnchanged.of(mapMergePos(pos, view)));
  if (mapped.length) other.dispatch({ effects: mapped });
}

const compareMatch = Decoration.mark({ class: 'cm-searchMatch' });
const compareMatchSelected = Decoration.mark({ class: 'cm-searchMatch cm-searchMatch-selected' });

/** Штатная подсветка CodeMirror рисуется только при открытой панели. */
function highlightCompareMatches(view: EditorView): DecorationSet {
  if (searchPanelOpen(view.state)) return Decoration.none;
  const query = getSearchQuery(view.state);
  if (!query.valid) return Decoration.none;
  const builder = new RangeSetBuilder<Decoration>();
  for (const range of view.visibleRanges) {
    const cursor = query.getCursor(view.state, range.from, range.to);
    for (let next = cursor.next(); !next.done; next = cursor.next()) {
      const match = next.value;
      if (!match || match.from >= match.to) continue;
      const selected = view.state.selection.ranges.some((sel) => sel.from === match.from && sel.to === match.to);
      builder.add(match.from, match.to, selected ? compareMatchSelected : compareMatch);
    }
  }
  return builder.finish();
}

const compareSearchHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet = Decoration.none;
    constructor(view: EditorView) {
      this.decorations = highlightCompareMatches(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        update.transactions.length > 0
      ) {
        this.decorations = highlightCompareMatches(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function searchExtension(): Extension[] {
  return [
    findWidget({
      scrollToMatch(range, view) {
        queueMicrotask(() => uncollapseTouching(view, range.from, range.to));
        return EditorView.scrollIntoView(range);
      },
    }),
    compareSearchHighlighter,
    physicalModHandlers({
      onKeyF: openSearchPanel,
      onKeyG: findNext,
      onShiftKeyG: findPrevious,
    }),
    layoutIndependentKeymap(),
    keymap.of([...searchKeymap]),
    EditorView.updateListener.of((update) => {
      if (!update.selectionSet) return;
      const { from, to } = update.state.selection.main;
      if (from === to) return;
      const view = update.view;
      queueMicrotask(() => uncollapseTouching(view, from, to));
    }),
  ];
}

function readOnlyBase(path: string, theme: EditorThemeId): Extension[] {
  return [
    lineNumbers(),
    langFor(path),
    themeExtension(normalizeEditorTheme(theme)),
    diffSelectTheme,
    ...searchExtension(),
    // Не contenteditable и не фокусируемый: клик не забирает фокус у нативного выделения.
    EditorView.editable.of(false),
    EditorState.readOnly.of(true),
  ];
}

/**
 * Отдаёт выделение браузеру: CM не делает preventDefault на mousedown, не читает
 * и не пишет DOM-выделение (selectionchange), не перехватывает copy.
 * Без этого в WKWebView drag сбрасывается на обычных строках; виджеты удалений CM
 * игнорирует сами, поэтому там выделение и работало.
 */
function enableNativeTextSelection(contentDOM: HTMLElement): () => void {
  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('.cm-collapsedLines, .cm-gutter, button, .cm-find, .cm-review-host, .cm-review-add')) return;
    event.stopImmediatePropagation();
  };
  const onCopy = (event: Event) => {
    event.stopPropagation();
  };
  const onSelectionChange = (event: Event) => {
    const sel = document.getSelection();
    const inside = (node: Node | null) => !!node && contentDOM.contains(node);
    if (!inside(sel?.anchorNode ?? null) && !inside(sel?.focusNode ?? null)) return;
    event.stopImmediatePropagation();
  };

  contentDOM.addEventListener('mousedown', onMouseDown, true);
  contentDOM.addEventListener('copy', onCopy, true);
  document.addEventListener('selectionchange', onSelectionChange, true);
  return () => {
    contentDOM.removeEventListener('mousedown', onMouseDown, true);
    contentDOM.removeEventListener('copy', onCopy, true);
    document.removeEventListener('selectionchange', onSelectionChange, true);
  };
}

function isEntryVisible(entry: DiffEntry): boolean {
  const dom = entry.view.dom;
  if (!dom.isConnected) return false;
  const keep = dom.closest('.keep-alive');
  if (keep?.classList.contains('off')) return false;
  return dom.getClientRects().length > 0;
}

function nativeQueryIn(view: EditorView): string {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed) return '';
  const anchor = sel.anchorNode;
  if (!anchor || !view.contentDOM.contains(anchor)) return '';
  const text = sel.toString();
  if (!text || text.length > 100 || text.includes('\n')) return '';
  return text;
}

export function openDiffFind(view: EditorView, query = ''): void {
  const fromNative = query || nativeQueryIn(view);
  openSearchPanel(view);
  if (fromNative) {
    view.dispatch({
      effects: setSearchQuery.of(new SearchQuery({ search: fromNative })),
    });
    const input = view.dom.querySelector<HTMLInputElement>('.cm-find [main-field]');
    if (input) {
      input.value = fromNative;
      input.focus();
      input.select();
    }
  }
}

function pickDiffView(event: KeyboardEvent): EditorView | null {
  const target = event.target;
  if (target instanceof Node) {
    for (const entry of registry) {
      if (!isEntryVisible(entry)) continue;
      if (entry.view.dom.contains(target)) return entry.view;
    }
  }

  const sel = document.getSelection();
  if (sel && !sel.isCollapsed && sel.anchorNode) {
    for (const entry of registry) {
      if (!isEntryVisible(entry)) continue;
      if (entry.view.contentDOM.contains(sel.anchorNode)) return entry.view;
    }
  }

  const pane =
    (target instanceof Element ? target.closest('.pane') : null) ??
    document.querySelector('.pane.focused');
  const candidates = [...registry].filter(
    (entry) => isEntryVisible(entry) && (!pane || pane.contains(entry.view.dom)),
  );
  if (!candidates.length) return null;
  candidates.sort(
    (a, b) => a.view.dom.getBoundingClientRect().top - b.view.dom.getBoundingClientRect().top,
  );
  const top = candidates[0].view.dom.getBoundingClientRect().top;
  const sameRow = candidates.filter(
    (entry) => Math.abs(entry.view.dom.getBoundingClientRect().top - top) < 2,
  );
  return (sameRow.find((entry) => entry.role === 'b' || entry.role === 'inline') ?? sameRow[0]).view;
}

function isHostVisible(el: Element): boolean {
  const keep = el.closest('.keep-alive');
  if (keep?.classList.contains('off')) return false;
  return el.getClientRects().length > 0;
}

function shouldHandleDiffFind(event: KeyboardEvent): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return false;

  for (const entry of registry) {
    if (!isEntryVisible(entry)) continue;
    if (entry.view.dom.contains(target)) return true;
  }

  if (target.closest('input, textarea, select, [contenteditable="true"]')) return false;
  if (target.closest('.cm-editor')) return false;
  if (target.closest('.xterm')) return false;

  const pane = document.querySelector('.pane.focused');
  if (!pane?.classList.contains('focused')) return false;
  if ([...registry].some((entry) => isEntryVisible(entry) && pane.contains(entry.view.dom))) {
    return true;
  }
  // Вкладка сравнения без раскрытых файлов — fallback раскроет.
  for (const host of pane.querySelectorAll('.compare, .diff-host')) {
    if (isHostVisible(host)) return true;
  }
  return false;
}

function onGlobalFindKey(event: KeyboardEvent) {
  if (event.target instanceof Element && event.target.closest('.chat .list, .history-find')) return;
  const mod = (event.metaKey || event.ctrlKey) && !(event.metaKey && event.ctrlKey);
  if (!mod || event.altKey || event.shiftKey || event.code !== 'KeyF') return;
  if (openCompareTabFind(event)) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (!shouldHandleDiffFind(event)) return;
  const view = pickDiffView(event);
  if (view) {
    event.preventDefault();
    event.stopPropagation();
    openDiffFind(view);
    return;
  }
  for (const fallback of findFallbacks) {
    if (!fallback()) continue;
    event.preventDefault();
    event.stopPropagation();
    return;
  }
}

function selectionIn(host: Element): string {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !sel.anchorNode || !host.contains(sel.anchorNode)) return '';
  const text = sel.toString();
  if (!text || text.length > 100 || text.includes('\n')) return '';
  return text;
}

/** Видимая вкладка сравнения перехватывает Mod-F. Фокус в поле вне неё не трогаем. */
function openCompareTabFind(event: KeyboardEvent): boolean {
  const target = event.target;
  if (target instanceof Element) {
    if (target.closest('.xterm')) return false;
    const field = target.closest('input, textarea, select, [contenteditable="true"]');
    if (field?.closest('.cm-review-host')) return false;
    if (field && !field.closest('.compare')) return false;
  }
  const pane =
    (target instanceof Element ? target.closest('.pane') : null) ??
    document.querySelector('.pane.focused');
  if (!(pane instanceof Element) || !pane.classList.contains('focused')) return false;
  const host = [...pane.querySelectorAll('.compare')].find((el) => isHostVisible(el));
  if (!host) return false;
  const seed = selectionIn(host);
  for (const open of compareFindOpeners) {
    if (open(seed)) return true;
  }
  return false;
}

function bindFindListener() {
  if (findListenerBound) return;
  findListenerBound = true;
  window.addEventListener('keydown', onGlobalFindKey, true);
}

function unbindFindListenerIfIdle() {
  if (registry.size || findFallbacks.size || compareFindOpeners.size) return;
  if (!findListenerBound) return;
  findListenerBound = false;
  window.removeEventListener('keydown', onGlobalFindKey, true);
}

function registerView(view: EditorView, role: DiffRole): () => void {
  const entry: DiffEntry = { view, role };
  registry.add(entry);
  bindFindListener();
  return () => {
    registry.delete(entry);
    unbindFindListenerIfIdle();
  };
}

function compareViewFor(path: string): EditorView | null {
  for (const entry of registry) {
    if (!isEntryVisible(entry) || entry.role === 'a') continue;
    if (entry.view.dom.closest(`[data-compare-path="${CSS.escape(path)}"]`)) return entry.view;
  }
  return null;
}

/** Подсветка запроса на открытых редакторах сравнения, без панели CodeMirror. */
export function setCompareSearchQuery(root: HTMLElement | null, query: string): void {
  if (!root) return;
  const caseSensitive = query.toLowerCase() !== query;
  const next = new SearchQuery({ search: query, caseSensitive });
  for (const entry of registry) {
    if (entry.role === 'a' || !root.contains(entry.view.dom)) continue;
    closeSearchPanel(entry.view);
    entry.view.dispatch({ effects: setSearchQuery.of(next) });
  }
}

/** Выделяет диапазон в текущей стороне файла и разворачивает свёрнутый контекст. */
export function revealCompareMatch(path: string, from: number, to: number): boolean {
  const view = compareViewFor(path);
  if (!view) return false;
  const doc = view.state.doc.length;
  const anchor = Math.max(0, Math.min(from, doc));
  const head = Math.max(anchor, Math.min(to, doc));
  uncollapseTouching(view, anchor, head);
  view.dispatch({
    selection: { anchor, head },
    scrollIntoView: true,
  });
  return true;
}

/** Ждёт появления diff-редактора внутри `[data-compare-path]`. */
export function waitForCompareDiffView(path: string, timeoutMs = 2500): Promise<EditorView | null> {
  const started = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      for (const entry of registry) {
        if (!isEntryVisible(entry)) continue;
        if (!entry.view.dom.closest(`[data-compare-path="${CSS.escape(path)}"]`)) continue;
        if (entry.role === 'a') continue;
        resolve(entry.view);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        resolve(null);
        return;
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
}

/**
 * Монтирует diff в `parent`. Возвращает функцию очистки.
 * `inline`: один редактор с текущим текстом и удалёнными строками внутри.
 * `side-by-side`: два редактора, выровненные по строкам.
 */
export function mountDiffView(parent: HTMLElement, input: DiffViewInput): () => void {
  const { path, before, after, mode, theme, review = false } = input;
  const reviewExt = (role: 'a' | 'b' | 'inline') => (review ? reviewExtension(path, role) : []);

  if (mode === 'inline') {
    const view = new EditorView({
      parent,
      doc: after,
      extensions: [
        ...readOnlyBase(path, theme),
        ...reviewExt('inline'),
        unifiedMergeView({
          original: before,
          highlightChanges: true,
          gutter: true,
          syntaxHighlightDeletions: true,
          mergeControls: false,
          collapseUnchanged: COLLAPSE,
        }),
      ],
    });
    const stopNative = enableNativeTextSelection(view.contentDOM);
    const unregister = registerView(view, 'inline');
    return () => {
      unregister();
      stopNative();
      view.destroy();
    };
  }

  const view = new MergeView({
    parent,
    orientation: 'a-b',
    highlightChanges: true,
    gutter: true,
    collapseUnchanged: COLLAPSE,
    a: { doc: before, extensions: [...readOnlyBase(path, theme), ...reviewExt('a')] },
    b: { doc: after, extensions: [...readOnlyBase(path, theme), ...reviewExt('b')] },
  });
  const stopA = enableNativeTextSelection(view.a.contentDOM);
  const stopB = enableNativeTextSelection(view.b.contentDOM);
  const unregisterA = registerView(view.a, 'a');
  const unregisterB = registerView(view.b, 'b');
  const realign = () => view.a.requestMeasure();
  const frame = requestAnimationFrame(realign);
  const observer = new ResizeObserver(realign);
  observer.observe(parent);
  return () => {
    unregisterA();
    unregisterB();
    stopA();
    stopB();
    cancelAnimationFrame(frame);
    observer.disconnect();
    view.destroy();
  };
}

import { getChunks, getOriginalDoc, mergeViewSiblings, uncollapseUnchanged } from '@codemirror/merge';
import { RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { mount, unmount } from 'svelte';
import CompareReviewCard from '../../components/CompareReviewCard.svelte';
import {
  placedReviewCards,
  reviewCardHeight,
  reviewContextMenu,
  reviewDecorVersion,
  reviewLineCounts,
  reviewRangeEnd,
  type ReviewCard,
  type ReviewSide,
} from './review-threads';
import { get } from 'svelte/store';

export type ReviewRole = 'a' | 'b' | 'inline';

/** Block widgets have to live in a state field. A view plugin is not allowed to provide them. */
const setReviewDeco = StateEffect.define<DecorationSet>();

const reviewDecorations = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setReviewDeco)) return effect.value;
    }
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

type LineHit = {
  side: ReviewSide;
  line: number;
  lineText: string;
  /** Position in this editor used to uncollapse folded context. */
  pos: number;
};

function endLineOf(card: ReviewCard): number {
  return reviewRangeEnd(card);
}

/** Prefer the last line of the range, and fall back to the first when it has left the document. */
function clampedLine(card: ReviewCard, max: number): number {
  const end = endLineOf(card);
  if (end >= 1 && end <= max) return end;
  if (card.line >= 1 && card.line <= max) return card.line;
  return end;
}

class CardWidget extends WidgetType {
  private component: ReturnType<typeof mount> | null = null;

  constructor(readonly cardId: string) {
    super();
  }

  eq(other: CardWidget) {
    return other.cardId === this.cardId;
  }

  toDOM() {
    const host = document.createElement('div');
    host.className = 'cm-review-host';
    this.component = mount(CompareReviewCard, { target: host, props: { itemId: this.cardId } });
    return host;
  }

  destroy(_dom: HTMLElement) {
    const component = this.component;
    this.component = null;
    if (component) void unmount(component);
  }

  ignoreEvent() {
    return true;
  }

  get estimatedHeight() {
    return reviewCardHeight(this.cardId) || 120;
  }
}

class SpacerWidget extends WidgetType {
  constructor(
    readonly key: string,
    readonly height: number,
  ) {
    super();
  }

  eq(other: SpacerWidget) {
    return other.key === this.key && other.height === this.height;
  }

  toDOM() {
    const el = document.createElement('div');
    el.className = 'cm-review-spacer';
    el.style.height = `${this.height}px`;
    return el;
  }

  ignoreEvent() {
    return true;
  }

  get estimatedHeight() {
    return this.height;
  }
}

function mapPos(pos: number, view: EditorView): number {
  const info = getChunks(view.state);
  if (!info?.side) return pos;
  const isA = info.side === 'a';
  let startOur = 0;
  let startOther = 0;
  for (let i = 0; ; i += 1) {
    const next = i < info.chunks.length ? info.chunks[i] : null;
    if (!next || (isA ? next.fromA : next.fromB) >= pos) return startOther + (pos - startOur);
    [startOur, startOther] = isA ? [next.toA, next.toB] : [next.toB, next.toA];
  }
}

function uncollapseAround(view: EditorView, from: number, to: number) {
  const starts: number[] = [];
  for (const set of view.state.facet(EditorView.decorations)) {
    const deco = typeof set === 'function' ? set(view) : set;
    deco.between(from, to, (decoFrom, _decoTo, value) => {
      const widget = value.spec.widget as WidgetType | undefined;
      if (value.spec.block && widget && !(widget instanceof CardWidget) && !(widget instanceof SpacerWidget)) {
        starts.push(decoFrom);
      }
    });
  }
  if (!starts.length) return;
  view.dispatch({ effects: starts.map((pos) => uncollapseUnchanged.of(pos)) });
}

function lineEnd(view: EditorView, line: number): number | null {
  if (line < 1 || line > view.state.doc.lines) return null;
  return view.state.doc.line(line).to;
}

type AnchorPos = { pos: number; before: boolean };

/**
 * A card on a deleted inline row is mounted inside the chunk, under that row.
 * A block widget at `fromB` would sit under the whole deletion and scroll the editor there.
 */
function inlinePos(view: EditorView, card: ReviewCard): AnchorPos | null {
  if (card.side === 'new') {
    const pos = lineEnd(view, clampedLine(card, view.state.doc.lines));
    return pos == null ? null : { pos, before: false };
  }
  let original;
  try {
    original = getOriginalDoc(view.state);
  } catch {
    const pos = lineEnd(view, clampedLine(card, view.state.doc.lines));
    return pos == null ? null : { pos, before: false };
  }
  const line = clampedLine(card, original.lines);
  if (line < 1 || line > original.lines) return null;
  const from = original.line(line).from;
  const info = getChunks(view.state);
  if (!info) {
    const pos = lineEnd(view, Math.min(card.line, view.state.doc.lines));
    return pos == null ? null : { pos, before: false };
  }
  for (const chunk of info.chunks) {
    if (chunk.fromA !== chunk.toA && from >= chunk.fromA && from < chunk.toA) return null;
  }
  let startA = 0;
  let startB = 0;
  for (const chunk of info.chunks) {
    if (from < chunk.fromA) break;
    startA = chunk.toA;
    startB = chunk.toB;
  }
  const mapped = Math.max(0, Math.min(startB + (from - startA), view.state.doc.length));
  const pos = lineEnd(view, view.state.doc.lineAt(mapped).number);
  return pos == null ? null : { pos, before: false };
}

type DeletedChunkHit = {
  chunkDom: HTMLElement;
  /** 1-based original line of the first `.cm-deletedLine` in the chunk. */
  startLine: number;
  rows: HTMLElement[];
};

function deletedChunkHit(view: EditorView, chunkDom: Element): DeletedChunkHit | null {
  if (!(chunkDom instanceof HTMLElement)) return null;
  let original;
  try {
    original = getOriginalDoc(view.state);
  } catch {
    return null;
  }
  const info = getChunks(view.state);
  if (!info) return null;
  const pos = view.posAtDOM(chunkDom);
  const chunk =
    info.chunks.find((item) => item.fromB === pos) ??
    info.chunks.find((item) => item.fromA < item.toA && item.fromB <= pos && pos <= item.toB);
  if (!chunk || chunk.fromA === chunk.toA) return null;
  const rows = [...chunkDom.querySelectorAll(':scope > .cm-deletedLine')].filter(
    (row): row is HTMLElement => row instanceof HTMLElement,
  );
  if (!rows.length) return null;
  return { chunkDom, startLine: original.lineAt(chunk.fromA).number, rows };
}

/** Editor selection inside a deleted chunk is a DOM selection, not a document selection. */
function deletedSelection(
  view: EditorView,
  row: Element,
): { line: number; endLine: number; lineText: string; copyText: string } | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const chunkDom = row.closest('.cm-deletedChunk');
  if (!chunkDom) return null;
  const range = selection.getRangeAt(0);
  if (!chunkDom.contains(range.startContainer) || !chunkDom.contains(range.endContainer)) return null;
  const hit = deletedChunkHit(view, chunkDom);
  if (!hit) return null;
  const rowOf = (node: Node) => {
    const el = node instanceof Element ? node : node.parentElement;
    const line = el?.closest('.cm-deletedLine');
    return line instanceof HTMLElement ? line : null;
  };
  const startRow = rowOf(range.startContainer);
  const endRow = rowOf(range.endContainer);
  if (!startRow || !endRow) return null;
  const start = hit.rows.indexOf(startRow);
  const end = hit.rows.indexOf(endRow);
  const click = hit.rows.indexOf(row instanceof HTMLElement ? row : hit.rows[0]);
  if (start < 0 || end < 0 || click < 0) return null;
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  if (click < lo || click > hi) return null;
  let original;
  try {
    original = getOriginalDoc(view.state);
  } catch {
    return null;
  }
  const line = hit.startLine + lo;
  const endLine = hit.startLine + hi;
  if (line < 1 || endLine > original.lines) return null;
  const copyText = selection.toString();
  return {
    line,
    endLine,
    lineText: endLine === line ? (original.line(line).text) : copyText,
    copyText,
  };
}

const patchedChunks = new WeakSet<HTMLElement>();

/** Clicks in the card must not become an editor selection at the end of the deletion. */
function ignoreReviewHost(chunkDom: HTMLElement) {
  if (patchedChunks.has(chunkDom)) return;
  const tile = (chunkDom as HTMLElement & { cmTile?: { widget?: { ignoreEvent: (event: Event) => boolean } } }).cmTile;
  const widget = tile?.widget;
  if (!widget) return;
  const original = widget.ignoreEvent.bind(widget);
  widget.ignoreEvent = (event: Event) => {
    const nodes: Node[] = [];
    if (event.target instanceof Node) nodes.push(event.target);
    const selection = window.getSelection();
    if (selection?.anchorNode) nodes.push(selection.anchorNode);
    for (const node of nodes) {
      const el = node instanceof Element ? node : node.parentElement;
      if (el?.closest('.cm-review-host')) return true;
    }
    return original(event);
  };
  patchedChunks.add(chunkDom);
}

function deletedHover(view: EditorView, event: MouseEvent): LineHit | null {
  const target = event.target;
  if (!(target instanceof Element)) return null;
  const row = target.closest('.cm-deletedLine');
  if (!row || !view.dom.contains(row)) return null;
  const chunkDom = row.closest('.cm-deletedChunk');
  if (!chunkDom) return null;
  const hit = deletedChunkHit(view, chunkDom);
  if (!hit) return null;
  const index = hit.rows.indexOf(row instanceof HTMLElement ? row : hit.rows[0]);
  if (index < 0) return null;
  let original;
  try {
    original = getOriginalDoc(view.state);
  } catch {
    return null;
  }
  const line = hit.startLine + index;
  if (line < 1 || line > original.lines) return null;
  return { side: 'old', line, lineText: original.line(line).text, pos: view.posAtDOM(chunkDom) };
}

function inDeletedChunk(view: EditorView, line: number): boolean {
  let original;
  try {
    original = getOriginalDoc(view.state);
  } catch {
    return false;
  }
  if (line < 1 || line > original.lines) return false;
  const from = original.line(line).from;
  const info = getChunks(view.state);
  return !!info?.chunks.some((item) => item.fromA !== item.toA && from >= item.fromA && from < item.toA);
}

/** The deleted row a card should sit under. Null when that line is not a deleted chunk row. */
function deletedCardRow(view: EditorView, line: number): HTMLElement | null {
  let original;
  try {
    original = getOriginalDoc(view.state);
  } catch {
    return null;
  }
  if (line < 1 || line > original.lines) return null;
  const from = original.line(line).from;
  const info = getChunks(view.state);
  const chunk = info?.chunks.find((item) => item.fromA !== item.toA && from >= item.fromA && from < item.toA);
  if (!chunk) return null;
  for (const chunkDom of view.dom.querySelectorAll('.cm-deletedChunk')) {
    if (view.posAtDOM(chunkDom) !== chunk.fromB) continue;
    const hit = deletedChunkHit(view, chunkDom);
    if (!hit) return null;
    return hit.rows[line - hit.startLine] ?? null;
  }
  return null;
}

function cardsForEditor(path: string, role: ReviewRole): ReviewCard[] {
  const counts = get(reviewLineCounts);
  const { line } = placedReviewCards(new Set([path]), counts);
  return line.filter((card) => card.path === path && (role === 'inline' || (role === 'a' ? card.side === 'old' : card.side === 'new')));
}

function anchorPos(view: EditorView, role: ReviewRole, card: ReviewCard): AnchorPos | null {
  if (role === 'inline') return inlinePos(view, card);
  const pos = lineEnd(view, clampedLine(card, view.state.doc.lines));
  return pos == null ? null : { pos, before: false };
}

function buildDecorations(view: EditorView, path: string, role: ReviewRole): DecorationSet {
  const own = cardsForEditor(path, role);
  const marks: { pos: number; side: number; deco: Decoration }[] = [];
  let afterSide = 1;
  let beforeSide = -0.5;
  for (const card of own) {
    const anchor = anchorPos(view, role, card);
    if (!anchor) continue;
    const side = anchor.before ? beforeSide : afterSide;
    if (anchor.before) beforeSide += 0.01;
    else afterSide += 1;
    marks.push({
      pos: anchor.pos,
      side,
      deco: Decoration.widget({ widget: new CardWidget(card.id), block: true, side }),
    });
  }

  if (role !== 'inline') {
    const siblings = mergeViewSiblings(view);
    const other = siblings ? (siblings.a === view ? siblings.b : siblings.a) : null;
    if (other) {
      const opposite = cardsForEditor(path, role === 'a' ? 'b' : 'a');
      let spacerSide = -1;
      for (const card of opposite) {
        const height = reviewCardHeight(card.id);
        const line = clampedLine(card, other.state.doc.lines);
        if (height <= 0 || line < 1 || line > other.state.doc.lines) continue;
        const mapped = mapPos(other.state.doc.line(line).from, other);
        const pos = lineEnd(view, view.state.doc.lineAt(Math.max(0, Math.min(mapped, view.state.doc.length))).number);
        if (pos == null) continue;
        marks.push({
          pos,
          side: spacerSide,
          deco: Decoration.widget({
            widget: new SpacerWidget(card.id, height),
            block: true,
            side: spacerSide,
          }),
        });
        spacerSide -= 1;
      }
    }
  }

  marks.sort((a, b) => a.pos - b.pos || a.side - b.side);
  const builder = new RangeSetBuilder<Decoration>();
  for (const mark of marks) builder.add(mark.pos, mark.pos, mark.deco);
  return builder.finish();
}

const reviewTheme = EditorView.theme({
  '.cm-review-host': {
    display: 'flow-root',
    boxSizing: 'border-box',
    contain: 'inline-size',
    width: '100%',
    minWidth: '0',
    maxWidth: '100%',
    overflowX: 'hidden',
    whiteSpace: 'normal',
    fontFamily: 'var(--chat-font, var(--font-sans, system-ui, sans-serif))',
    fontSize: 'var(--chat-font-size, 0.875rem)',
    lineHeight: '1.45',
  },
  '.cm-review-spacer': {
    pointerEvents: 'none',
  },
});

type DeletedHost = {
  host: HTMLDivElement;
  component: ReturnType<typeof mount>;
};

class ReviewLayer {
  private dead = false;
  private frame = 0;
  private refreshQueued = false;
  private placeQueued = false;
  private deletedHosts = new Map<string, DeletedHost>();
  private unsub: () => void;

  constructor(
    readonly view: EditorView,
    readonly path: string,
    readonly role: ReviewRole,
  ) {
    this.view.dom.addEventListener('contextmenu', this.onContextMenu);
    let initial = true;
    this.unsub = reviewDecorVersion.subscribe(() => {
      if (initial) {
        initial = false;
        return;
      }
      this.scheduleRefresh();
    });
    this.scheduleRefresh();
  }

  private scheduleRefresh() {
    this.refreshQueued = true;
    this.pump();
  }

  private schedulePlace() {
    this.placeQueued = true;
    this.pump();
  }

  private pump() {
    if (this.dead || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.dead) return;
      const refresh = this.refreshQueued;
      this.refreshQueued = false;
      if (refresh) {
        this.view.dispatch({ effects: setReviewDeco.of(buildDecorations(this.view, this.path, this.role)) });
      }
      if (this.dead) return;
      if (refresh || this.placeQueued) {
        this.placeQueued = false;
        this.placeDeletedCards();
      }
    });
  }

  update(update: ViewUpdate) {
    if (update.docChanged) this.scheduleRefresh();
    else if (update.geometryChanged || update.viewportChanged) this.schedulePlace();
  }

  destroy() {
    this.dead = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.unsub();
    this.view.dom.removeEventListener('contextmenu', this.onContextMenu);
    for (const slot of this.deletedHosts.values()) {
      void unmount(slot.component);
      slot.host.remove();
    }
    this.deletedHosts.clear();
  }

  private lineAt(event: MouseEvent): LineHit | null {
    const deleted = this.role === 'inline' ? deletedHover(this.view, event) : null;
    if (deleted) return deleted;
    const pos = this.view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos == null) return null;
    const line = this.view.state.doc.lineAt(pos);
    return {
      side: this.role === 'a' ? 'old' : 'new',
      line: line.number,
      lineText: line.text,
      pos: line.from,
    };
  }

  private onContextMenu = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Node) || !this.view.dom.contains(target)) return;
    if (target instanceof Element && target.closest('.cm-review-host')) return;
    const hit = this.lineAt(event);
    if (!hit) return;
    event.preventDefault();
    event.stopPropagation();
    const deletedLine = hit.side === 'old' && this.role === 'inline';
    const deletedRange =
      deletedLine && event.target instanceof Element
        ? deletedSelection(this.view, event.target.closest('.cm-deletedLine') ?? event.target)
        : null;
    const sel = this.view.state.selection.main;
    const clickPos = this.view.posAtCoords({ x: event.clientX, y: event.clientY });
    const inside =
      !deletedLine &&
      !sel.empty &&
      clickPos != null &&
      clickPos >= sel.from &&
      clickPos <= sel.to;
    let line = hit.line;
    let endLine = hit.line;
    let lineText = hit.lineText;
    let from = hit.pos;
    let to = hit.pos;
    if (deletedRange) {
      line = deletedRange.line;
      endLine = deletedRange.endLine;
      lineText = deletedRange.lineText;
    } else if (inside) {
      const endPos = sel.to > sel.from ? sel.to - 1 : sel.from;
      line = this.view.state.doc.lineAt(sel.from).number;
      endLine = this.view.state.doc.lineAt(endPos).number;
      if (endLine < line) endLine = line;
      lineText = endLine === line ? this.view.state.doc.line(line).text : this.view.state.sliceDoc(sel.from, sel.to);
      from = sel.from;
      to = endPos;
    }
    const copyText = deletedRange
      ? deletedRange.copyText
      : !sel.empty && !deletedLine
        ? this.view.state.sliceDoc(sel.from, sel.to)
        : hit.lineText;
    const view = this.view;
    reviewContextMenu.set({
      x: event.clientX,
      y: event.clientY,
      path: this.path,
      side: hit.side,
      line,
      endLine,
      lineText,
      copyText,
      selected: !!deletedRange || inside,
      reveal: () => {
        // The deleted rows are already on screen. Unfolding around them jumps the viewport.
        if (this.dead || deletedLine) return;
        uncollapseAround(view, from, to);
      },
    });
  };

  /** Mount cards under deleted rows. The same host is moved back if the chunk DOM is rebuilt. */
  private placeDeletedCards() {
    if (this.role !== 'inline') return;
    const live = new Set<string>();
    let moved = false;
    for (const card of cardsForEditor(this.path, this.role)) {
      if (card.side !== 'old') continue;
      const row = deletedCardRow(this.view, endLineOf(card));
      if (!row) continue;
      live.add(card.id);
      const chunkDom = row.closest('.cm-deletedChunk');
      if (chunkDom instanceof HTMLElement) ignoreReviewHost(chunkDom);
      let slot = this.deletedHosts.get(card.id);
      if (!slot) {
        const host = document.createElement('div');
        host.className = 'cm-review-host';
        row.after(host);
        slot = { host, component: mount(CompareReviewCard, { target: host, props: { itemId: card.id } }) };
        this.deletedHosts.set(card.id, slot);
        moved = true;
        continue;
      }
      if (slot.host.previousElementSibling !== row) {
        const detached = !slot.host.isConnected;
        row.after(slot.host);
        moved = true;
        if (detached) slot.host.querySelector<HTMLElement>('.editor')?.focus({ preventScroll: true });
      }
    }
    for (const [id, slot] of this.deletedHosts) {
      if (live.has(id)) continue;
      const card = cardsForEditor(this.path, this.role).find((item) => item.id === id);
      if (card?.side === 'old' && deletedCardRow(this.view, endLineOf(card)) == null && inDeletedChunk(this.view, endLineOf(card))) {
        continue;
      }
      void unmount(slot.component);
      slot.host.remove();
      this.deletedHosts.delete(id);
    }
    if (moved) this.view.requestMeasure();
  }
}

export function reviewExtension(path: string, role: ReviewRole) {
  const plugin = ViewPlugin.fromClass(
    class {
      private layer: ReviewLayer;

      constructor(view: EditorView) {
        this.layer = new ReviewLayer(view, path, role);
      }

      update(update: ViewUpdate) {
        this.layer.update(update);
      }

      destroy() {
        this.layer.destroy();
      }
    },
  );
  return [reviewDecorations, plugin, reviewTheme];
}

import { foldEffect } from '@codemirror/language';
import {
  EditorState,
  StateEffect,
  StateField,
  type Extension,
  type Range,
  type Text,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import {
  parseConflicts,
  resolveConflict,
  type ConflictAction,
  type ConflictBlock,
} from '../git/merge/conflict-parse';

/** Блок с позициями в документе CodeMirror. `from` — начало строки `<<<<<<<`, `to` — конец строки `>>>>>>>`. */
export type ConflictRange = ConflictBlock & { from: number; to: number };

export type ConflictNavInfo = { total: number; index: number };

export type ConflictButtonAction = ConflictAction | 'manual';

type ConflictFieldValue = {
  blocks: ConflictRange[];
  /** Позиции начала блоков, которые пользователь перевёл в Manual. Переносятся через правки. */
  manual: number[];
  decorations: DecorationSet;
};

const markManual = StateEffect.define<number>();

function rangesFor(doc: Text): ConflictRange[] {
  return parseConflicts(doc.toString()).map((block) => ({
    ...block,
    from: doc.line(block.startLine).from,
    to: doc.line(block.endLine).to,
  }));
}

class ActionsWidget extends WidgetType {
  readonly currentLabel: string;
  readonly incomingLabel: string;

  constructor(currentLabel: string, incomingLabel: string) {
    super();
    this.currentLabel = currentLabel;
    this.incomingLabel = incomingLabel;
  }

  eq(other: ActionsWidget): boolean {
    return other.currentLabel === this.currentLabel && other.incomingLabel === this.incomingLabel;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-conflict-actions';

    const label = document.createElement('span');
    label.className = 'cm-conflict-title';
    label.textContent = 'Конфликт';
    wrap.appendChild(label);

    const items: Array<[ConflictButtonAction, string, string]> = [
      ['incoming', 'Accept incoming', `Принять входящие: ${this.incomingLabel || 'incoming'}`],
      ['current', 'Accept current', `Принять текущие: ${this.currentLabel || 'HEAD'}`],
      ['both', 'Accept both', 'Принять обе стороны: сначала текущие, затем входящие'],
      ['manual', 'Manual', 'Править вручную: свернуть блок и убрать подсветку'],
    ];
    for (const [action, text, title] of items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.title = title;
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        runActionFromWidget(view, wrap, action);
      });
      wrap.appendChild(button);
    }
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function runActionFromWidget(view: EditorView, dom: HTMLElement, action: ConflictButtonAction): void {
  const pos = view.posAtDOM(dom);
  const blocks = view.state.field(conflictField, false)?.blocks ?? [];
  const block =
    blocks.find((b) => b.from === pos) ?? blocks.find((b) => pos >= b.from && pos <= b.to);
  if (block) applyConflictAction(view, block, action);
}

function buildDecorations(doc: Text, blocks: ConflictRange[], manual: number[]): DecorationSet {
  const marks: Array<Range<Decoration>> = [];
  const line = (no: number, cls: string) => {
    marks.push(Decoration.line({ class: cls }).range(doc.line(no).from));
  };
  const lines = (from: number, to: number, cls: string) => {
    for (let no = from; no <= to; no += 1) line(no, cls);
  };

  for (const block of blocks) {
    marks.push(
      Decoration.widget({
        widget: new ActionsWidget(block.currentLabel, block.incomingLabel),
        block: true,
        side: -1,
      }).range(block.from),
    );
    // Manual: подсветку убираем, маркеры остаются обычными строками.
    if (manual.includes(block.from)) continue;

    line(block.startLine, 'cm-conflict-marker');
    line(block.separatorLine, 'cm-conflict-marker');
    line(block.endLine, 'cm-conflict-marker');
    if (block.baseLine !== null) {
      line(block.baseLine, 'cm-conflict-marker');
      lines(block.baseLine + 1, block.separatorLine - 1, 'cm-conflict-base');
      lines(block.startLine + 1, block.baseLine - 1, 'cm-conflict-current');
    } else {
      lines(block.startLine + 1, block.separatorLine - 1, 'cm-conflict-current');
    }
    lines(block.separatorLine + 1, block.endLine - 1, 'cm-conflict-incoming');
  }
  return Decoration.set(marks, true);
}

const conflictField = StateField.define<ConflictFieldValue>({
  create(state) {
    const blocks = rangesFor(state.doc);
    return { blocks, manual: [], decorations: buildDecorations(state.doc, blocks, []) };
  },
  update(value, tr) {
    let manual = tr.docChanged ? value.manual.map((pos) => tr.changes.mapPos(pos)) : value.manual;
    for (const effect of tr.effects) {
      if (effect.is(markManual)) manual = [...manual, effect.value];
    }
    if (!tr.docChanged && manual === value.manual) return value;
    const blocks = tr.docChanged ? rangesFor(tr.state.doc) : value.blocks;
    return { blocks, manual, decorations: buildDecorations(tr.state.doc, blocks, manual) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

/**
 * Применяет действие к блоку. Accept переписывает текст блока одной транзакцией
 * (попадает в undo и в updateFileContent). Manual сворачивает блок после первого маркера.
 */
export function applyConflictAction(view: EditorView, block: ConflictRange, action: ConflictButtonAction): void {
  const doc = view.state.doc;
  if (action === 'manual') {
    view.dispatch({
      effects: [
        foldEffect.of({ from: doc.line(block.startLine).to, to: doc.line(block.endLine).to }),
        markManual.of(block.from),
      ],
    });
    return;
  }

  const source = doc.sliceString(block.from, block.to);
  const [parsed] = parseConflicts(source);
  if (!parsed) return;
  const insert = resolveConflict(source, parsed, action);
  let to = block.to;
  // Пустой результат: убираем и перевод строки после блока, иначе останется пустая строка.
  if (insert === '' && doc.sliceString(to, to + 1) === '\n') to += 1;
  view.dispatch({
    changes: { from: block.from, to, insert },
    userEvent: 'input.conflict',
  });
}

/** Сводка для навигационной панели: номер текущего блока и общее число. */
export function conflictNavInfo(state: EditorState): ConflictNavInfo {
  const blocks = state.field(conflictField, false)?.blocks ?? [];
  if (!blocks.length) return { total: 0, index: 0 };
  const head = state.selection.main.head;
  const containing = blocks.findIndex((b) => head >= b.from && head <= b.to);
  if (containing >= 0) return { total: blocks.length, index: containing + 1 };
  const passed = blocks.filter((b) => b.from < head).length;
  return { total: blocks.length, index: Math.max(1, passed) };
}

/** Переход к следующему или предыдущему конфликту с циклическим обходом. */
export function gotoConflict(view: EditorView, dir: 'next' | 'prev'): boolean {
  const blocks = view.state.field(conflictField, false)?.blocks ?? [];
  if (!blocks.length) return false;
  const head = view.state.selection.main.head;
  const containing = blocks.findIndex((b) => head >= b.from && head <= b.to);
  const anchor = containing >= 0 ? blocks[containing].from : head;

  const target =
    dir === 'next'
      ? (blocks.find((b) => b.from > anchor) ?? blocks[0])
      : ([...blocks].reverse().find((b) => b.from < anchor) ?? blocks[blocks.length - 1]);

  view.dispatch({
    selection: { anchor: target.from },
    effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
  });
  view.focus();
  return true;
}

function infoPlugin(onInfo: (info: ConflictNavInfo) => void): Extension {
  return ViewPlugin.define((view) => {
    let last: ConflictNavInfo | null = null;
    const report = (state: EditorState) => {
      const next = conflictNavInfo(state);
      if (last && last.total === next.total && last.index === next.index) return;
      last = next;
      onInfo(next);
    };
    report(view.state);
    return {
      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.focusChanged) report(update.state);
      },
    };
  });
}

const conflictTheme = EditorView.baseTheme({
  '.cm-conflict-marker': {
    fontWeight: '600',
    backgroundColor: 'color-mix(in srgb, var(--fg-muted) 16%, transparent)',
  },
  '.cm-conflict-current': {
    backgroundColor: 'color-mix(in srgb, var(--success) 16%, transparent)',
  },
  '.cm-conflict-incoming': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 16%, transparent)',
  },
  '.cm-conflict-base': {
    backgroundColor: 'color-mix(in srgb, var(--warning) 14%, transparent)',
  },
  '.cm-conflict-actions': {
    display: 'flex',
    alignItems: 'center',
    gap: '0.35rem',
    padding: '0.2rem 0.5rem',
    fontFamily: 'var(--font-sans)',
    fontSize: '0.72rem',
    color: 'var(--fg-muted)',
    background: 'var(--bg-elevated)',
    borderBottom: '1px solid var(--border)',
  },
  '.cm-conflict-title': {
    marginRight: '0.25rem',
    fontWeight: '600',
  },
  '.cm-conflict-actions button': {
    font: 'inherit',
    padding: '0.1rem 0.45rem',
    border: '1px solid var(--border)',
    borderRadius: '4px',
    background: 'var(--bg)',
    color: 'var(--fg)',
    cursor: 'pointer',
  },
  '.cm-conflict-actions button:hover': {
    background: 'var(--bg-hover)',
  },
});

/**
 * Расширение разрешения конфликтов. Ставится только в режиме «Разрешить конфликты»
 * (CodeEditor держит его в compartment). `onInfo` получает номер текущего блока для навигационной панели.
 */
export function mergeConflictExtension(onInfo: (info: ConflictNavInfo) => void): Extension {
  return [
    conflictField,
    conflictTheme,
    keymap.of([
      {
        key: 'F8',
        run: (view) => gotoConflict(view, 'next'),
      },
      {
        key: 'Shift-F8',
        run: (view) => gotoConflict(view, 'prev'),
      },
    ]),
    infoPlugin(onInfo),
  ];
}

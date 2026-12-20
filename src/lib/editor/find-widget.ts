import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  setSearchQuery,
} from '@codemirror/search';
import { EditorSelection, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, runScopeHandlers, type Panel, type ViewUpdate } from '@codemirror/view';
import { locale, tr } from '../i18n';
import { matchesPhysical } from './physical-mod';

const MATCH_CAP = 999;

type Caret = { focused: boolean; start: number | null; end: number | null };

function rememberCaret(field: HTMLInputElement): Caret {
  return {
    focused: field.ownerDocument.activeElement === field,
    start: field.selectionStart,
    end: field.selectionEnd,
  };
}

function restoreCaret(field: HTMLInputElement, caret: Caret) {
  if (!caret.focused) return;
  if (field.ownerDocument.activeElement !== field) field.focus();
  if (caret.start != null && caret.end != null) field.setSelectionRange(caret.start, caret.end);
}

function firstMatch(query: SearchQuery, state: EditorState, from: number, to?: number) {
  const step = query.getCursor(state, from, to).next() as {
    done?: boolean;
    value?: { from: number; to: number };
  };
  if (step.done || !step.value || step.value.from < 0) return null;
  return step.value;
}

function revealMatch(view: EditorView, query: SearchQuery) {
  const found = firstMatch(query, view.state, 0);
  if (!found) return;
  const range = EditorSelection.range(found.from, found.to);
  const sel = view.state.selection.main;
  const same = sel.from === found.from && sel.to === found.to;
  view.dispatch({
    ...(same ? {} : { selection: range }),
    effects: EditorView.scrollIntoView(range, { y: 'center' }),
    userEvent: 'select.search',
  });
}

function countMatches(query: SearchQuery, state: EditorState) {
  const sel = state.selection.main;
  let count = 0;
  let index = -1;
  let capped = false;
  const cursor = query.getCursor(state);
  for (;;) {
    const step = cursor.next() as { done?: boolean; value?: { from: number; to: number } };
    if (step.done || !step.value || step.value.from < 0) break;
    if (count >= MATCH_CAP) {
      capped = true;
      break;
    }
    if (step.value.from === sel.from && step.value.to === sel.to) index = count;
    count++;
  }
  return { count, index, capped };
}

function button(title: string, onClick: () => void, className = ''): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className ? `cm-find-btn ${className}` : 'cm-find-btn';
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.addEventListener('click', (event) => {
    event.preventDefault();
    onClick();
  });
  return btn;
}

function selectionIcon(): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  for (const y of [3.5, 8, 12.5]) {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', `M1 ${y}h14`);
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '1.4');
    line.setAttribute('stroke-linecap', 'round');
    svg.appendChild(line);
  }
  return svg;
}

class FindWidget implements Panel {
  readonly top = true;
  readonly dom: HTMLElement;
  private readonly searchField: HTMLInputElement;
  private readonly replaceField: HTMLInputElement | null;
  private readonly replaceRow: HTMLElement | null;
  private readonly counter: HTMLElement;
  private readonly caseBtn: HTMLButtonElement;
  private readonly wordBtn: HTMLButtonElement;
  private readonly reBtn: HTMLButtonElement;
  private readonly selBtn: HTMLButtonElement;
  private query: SearchQuery;
  private selectionLimit: { from: number; to: number } | null = null;
  private applying = false;
  private scrollFrame = 0;
  private localeUnsub: (() => void) | null = null;
  private chevronBtn: HTMLButtonElement | null = null;
  private prevBtn: HTMLButtonElement | null = null;
  private nextBtn: HTMLButtonElement | null = null;
  private closeBtn: HTMLButtonElement | null = null;
  private replaceOneBtn: HTMLButtonElement | null = null;
  private replaceAllBtn: HTMLButtonElement | null = null;

  private readonly selectionTest = (_match: string, _state: EditorState, from: number, to: number) => {
    const limit = this.selectionLimit;
    return !!limit && from >= limit.from && to <= limit.to;
  };

  constructor(private readonly view: EditorView) {
    this.query = getSearchQuery(view.state);
    const readOnly = view.state.readOnly;

    this.dom = document.createElement('div');
    this.dom.className = 'cm-find';
    this.dom.addEventListener('keydown', this.onKeyDown);

    const row = document.createElement('div');
    row.className = 'cm-find-row';

    if (!readOnly) {
      const chevron = button('', () => this.toggleReplace());
      chevron.classList.add('cm-find-chevron');
      chevron.textContent = '›';
      this.chevronBtn = chevron;
      row.appendChild(chevron);
    }

    this.searchField = document.createElement('input');
    this.searchField.className = 'cm-find-input';
    this.searchField.setAttribute('main-field', 'true');
    this.searchField.autocomplete = 'off';
    this.searchField.spellcheck = false;
    this.searchField.value = this.query.search;
    this.searchField.addEventListener('input', () => this.commit(true));
    this.searchField.addEventListener('paste', () => {
      queueMicrotask(() => {
        if (!this.searchField.isConnected) return;
        this.commit(true);
      });
    });
    this.searchField.addEventListener('keydown', (event) => {
      const mod = (event.metaKey || event.ctrlKey) && !(event.metaKey && event.ctrlKey);
      if (!mod || event.altKey || event.shiftKey || !matchesPhysical(event, 'KeyV')) return;
      // Не preventDefault: вставка должна пройти. К следующему кадру значение уже в поле.
      requestAnimationFrame(() => {
        if (!this.searchField.isConnected) return;
        this.commit(true);
      });
    });
    row.appendChild(this.searchField);

    this.caseBtn = this.toggle('', 'Aa', 'cm-find-case', this.query.caseSensitive);
    this.wordBtn = this.toggle('', 'ab', 'cm-find-word', this.query.wholeWord);
    this.reBtn = this.toggle('', '.*', 'cm-find-re', this.query.regexp);
    row.append(this.caseBtn, this.wordBtn, this.reBtn);

    this.counter = document.createElement('span');
    this.counter.className = 'cm-find-count';
    row.appendChild(this.counter);

    const prev = button('', () => {
      findPrevious(this.view);
      this.renderCounter();
    });
    prev.textContent = '↑';
    this.prevBtn = prev;
    const next = button('', () => {
      findNext(this.view);
      this.renderCounter();
    });
    next.textContent = '↓';
    this.nextBtn = next;
    row.append(prev, next);

    this.selBtn = button('', () => this.toggleSelection(), 'cm-find-sel');
    this.selBtn.appendChild(selectionIcon());
    this.selBtn.setAttribute('aria-pressed', 'false');
    row.appendChild(this.selBtn);

    const close = button('', () => closeSearchPanel(this.view), 'cm-find-close');
    close.textContent = '×';
    this.closeBtn = close;
    row.appendChild(close);
    this.dom.appendChild(row);

    if (readOnly) {
      this.replaceField = null;
      this.replaceRow = null;
    } else {
      this.replaceRow = document.createElement('div');
      this.replaceRow.className = 'cm-find-row cm-find-replace';
      this.replaceRow.hidden = true;
      this.replaceField = document.createElement('input');
      this.replaceField.className = 'cm-find-input';
      this.replaceField.autocomplete = 'off';
      this.replaceField.spellcheck = false;
      this.replaceField.value = this.query.replace;
      this.replaceField.addEventListener('input', () => this.commit(false));
      this.replaceRow.appendChild(this.replaceField);
      const one = button('', () => {
        this.commit(false);
        replaceNext(this.view);
        this.renderCounter();
      });
      one.classList.add('cm-find-text');
      this.replaceOneBtn = one;
      const all = button('', () => {
        this.commit(false);
        replaceAll(this.view);
        this.renderCounter();
      });
      all.classList.add('cm-find-text');
      this.replaceAllBtn = all;
      this.replaceRow.append(one, all);
      this.dom.appendChild(this.replaceRow);
    }

    this.localeUnsub = locale.subscribe(() => this.applyLabels());
  }

  mount() {
    this.searchField.select();
  }

  update(update: ViewUpdate) {
    // setSearchQuery приходит из чужого dispatch (повторный Ctrl+F). revealMatch
    // тоже диспатчит, а вложенный dispatch внутри update навсегда гасит плагин панелей.
    let reveal = false;
    for (const change of update.transactions) {
      for (const effect of change.effects) {
        if (effect.is(setSearchQuery) && !effect.value.eq(this.query)) {
          this.applyQuery(effect.value, false);
          reveal = true;
        }
      }
    }
    if (reveal) this.scheduleScroll();
    if (update.selectionSet || update.docChanged) this.renderCounter();
  }

  destroy() {
    this.localeUnsub?.();
    this.localeUnsub = null;
    this.scrollFrame++;
  }

  private applyLabels() {
    const tip = (el: HTMLElement | null, label: string) => {
      if (!el) return;
      el.title = label;
      el.setAttribute('aria-label', label);
    };
    tip(this.chevronBtn, tr('editor.find.toggleReplace'));
    this.searchField.setAttribute('aria-label', tr('editor.find'));
    this.searchField.placeholder = tr('editor.find');
    tip(this.caseBtn, tr('editor.find.case'));
    tip(this.wordBtn, tr('editor.find.wholeWord'));
    tip(this.reBtn, tr('editor.find.regexp'));
    tip(this.prevBtn, tr('editor.find.previousMatch'));
    tip(this.nextBtn, tr('editor.find.nextMatch'));
    tip(this.selBtn, tr('editor.find.inSelection'));
    tip(this.closeBtn, tr('editor.close'));
    if (this.replaceField) {
      const label = tr('editor.replace');
      this.replaceField.setAttribute('aria-label', label);
      this.replaceField.placeholder = label;
    }
    if (this.replaceOneBtn) {
      const label = tr('editor.replace');
      this.replaceOneBtn.textContent = label;
      tip(this.replaceOneBtn, label);
    }
    if (this.replaceAllBtn) {
      this.replaceAllBtn.textContent = tr('editor.find.allShort');
      tip(this.replaceAllBtn, tr('editor.find.replaceAll'));
    }
    this.renderCounter();
  }

  private toggle(title: string, label: string, className: string, on: boolean): HTMLButtonElement {
    const btn = button(title, () => {
      const next = btn.classList.toggle('on');
      btn.setAttribute('aria-pressed', next ? 'true' : 'false');
      this.commit(true);
    }, className);
    btn.textContent = label;
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on) btn.classList.add('on');
    return btn;
  }

  private toggleReplace() {
    if (!this.replaceRow) return;
    const open = this.replaceRow.hidden;
    this.replaceRow.hidden = !open;
    const chevron = this.dom.querySelector('.cm-find-chevron');
    chevron?.classList.toggle('on', open);
    chevron?.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) this.replaceField?.focus();
  }

  private toggleSelection() {
    if (this.selectionLimit) {
      this.selectionLimit = null;
      this.selBtn.classList.remove('on');
      this.selBtn.setAttribute('aria-pressed', 'false');
    } else {
      const sel = this.view.state.selection.main;
      if (sel.empty) return;
      this.selectionLimit = { from: sel.from, to: sel.to };
      this.selBtn.classList.add('on');
      this.selBtn.setAttribute('aria-pressed', 'true');
    }
    this.commit(true);
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (runScopeHandlers(this.view, event, 'search-panel')) {
      event.preventDefault();
      return;
    }
    if (event.key !== 'Enter') return;
    if (event.target === this.searchField) {
      event.preventDefault();
      (event.shiftKey ? findPrevious : findNext)(this.view);
      this.renderCounter();
      return;
    }
    if (event.target === this.replaceField) {
      event.preventDefault();
      this.commit(false);
      replaceNext(this.view);
      this.renderCounter();
    }
  };

  private buildQuery(): SearchQuery {
    return new SearchQuery({
      search: this.searchField.value,
      caseSensitive: this.caseBtn.classList.contains('on'),
      regexp: this.reBtn.classList.contains('on'),
      wholeWord: this.wordBtn.classList.contains('on'),
      replace: this.replaceField?.value ?? '',
      test: this.selectionLimit ? this.selectionTest : undefined,
    });
  }

  private commit(reveal: boolean) {
    if (this.applying) return;
    const query = this.buildQuery();
    const changed = !query.eq(this.query);
    const caret = rememberCaret(this.searchField);
    this.applying = true;
    try {
      this.query = query;
      if (changed) {
        this.view.dispatch({ effects: setSearchQuery.of(query) });
        restoreCaret(this.searchField, caret);
      }
      this.renderCounter();
      if (!reveal || !query.valid) return;
      revealMatch(this.view, query);
      restoreCaret(this.searchField, caret);
      this.scheduleScroll();
    } finally {
      this.applying = false;
    }
  }

  private applyQuery(query: SearchQuery, reveal: boolean) {
    this.query = query;
    if (this.searchField.value !== query.search) this.searchField.value = query.search;
    if (this.replaceField && this.replaceField.value !== query.replace) this.replaceField.value = query.replace;
    this.syncToggle(this.caseBtn, query.caseSensitive);
    this.syncToggle(this.wordBtn, query.wholeWord);
    this.syncToggle(this.reBtn, query.regexp);
    this.renderCounter();
    if (!reveal || !query.valid || this.applying) return;
    revealMatch(this.view, query);
    this.scheduleScroll();
  }

  private syncToggle(btn: HTMLButtonElement, on: boolean) {
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  private renderCounter() {
    if (!this.query.valid) {
      this.counter.textContent = '';
      return;
    }
    const { count, index, capped } = countMatches(this.query, this.view.state);
    if (count === 0) {
      this.counter.textContent = tr('editor.find.none');
      return;
    }
    const total = capped ? `${count}+` : String(count);
    this.counter.textContent =
      index >= 0
        ? tr('editor.find.count', { current: index + 1, total })
        : tr('editor.find.countOf', { total });
  }

  private scheduleScroll() {
    const frame = ++this.scrollFrame;
    const search = this.query.search;
    requestAnimationFrame(() => {
      if (frame !== this.scrollFrame || !this.dom.isConnected) return;
      if (!this.query.valid || this.query.search !== search) return;
      const caret = rememberCaret(this.searchField);
      revealMatch(this.view, this.query);
      restoreCaret(this.searchField, caret);
    });
  }
}

const findWidgetTheme = EditorView.baseTheme({
  '& .cm-panels-top:has(.cm-find), &light .cm-panels-top:has(.cm-find), &dark .cm-panels-top:has(.cm-find)': {
    height: '0',
    padding: '0',
    border: 'none',
    backgroundColor: 'transparent',
    overflow: 'visible',
    pointerEvents: 'none',
  },
  '.cm-panel.cm-find': {
    position: 'absolute',
    top: '6px',
    right: '14px',
    zIndex: '20',
    pointerEvents: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '4px',
    borderRadius: '6px',
    border: '1px solid #d0d7de',
    backgroundColor: '#ffffff',
    color: '#1f2328',
    boxShadow: '0 2px 8px rgba(0,0,0,0.16)',
    fontSize: '13px',
    maxWidth: 'calc(100% - 28px)',
  },
  '&dark .cm-panel.cm-find': {
    borderColor: '#30363d',
    backgroundColor: '#21262d',
    color: '#e6edf3',
    boxShadow: '0 2px 10px rgba(0,0,0,0.45)',
  },
  '.cm-find-row': {
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
  },
  '.cm-find-replace[hidden]': {
    display: 'none',
  },
  '.cm-find-input': {
    width: '180px',
    minWidth: '80px',
    flex: '1',
    margin: '0',
    padding: '2px 6px',
    border: '1px solid transparent',
    borderRadius: '4px',
    backgroundColor: '#f6f8fa',
    color: 'inherit',
    font: 'inherit',
    outline: 'none',
  },
  '&dark .cm-find-input': {
    backgroundColor: '#0d1117',
  },
  '.cm-find-input:focus': {
    borderColor: '#0969da',
  },
  '&dark .cm-find-input:focus': {
    borderColor: '#1f6feb',
  },
  '.cm-find-btn': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: '0',
    width: '22px',
    height: '22px',
    margin: '0',
    padding: '0',
    border: 'none',
    borderRadius: '4px',
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    lineHeight: '1',
    cursor: 'pointer',
  },
  '.cm-find-btn:hover': {
    backgroundColor: 'rgba(0,0,0,0.06)',
  },
  '&dark .cm-find-btn:hover': {
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  '.cm-find-btn.on': {
    backgroundColor: 'rgba(9,105,218,0.16)',
    color: '#0969da',
  },
  '&dark .cm-find-btn.on': {
    backgroundColor: 'rgba(56,139,253,0.24)',
    color: '#58a6ff',
  },
  '.cm-find-word': {
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
  },
  '.cm-find-chevron': {
    fontSize: '16px',
  },
  '.cm-find-chevron.on': {
    transform: 'rotate(90deg)',
  },
  '.cm-find-text': {
    width: 'auto',
    padding: '0 6px',
  },
  '.cm-find-count': {
    flexShrink: '0',
    minWidth: '3.2em',
    padding: '0 4px',
    fontSize: '12px',
    textAlign: 'center',
    whiteSpace: 'nowrap',
    opacity: '0.75',
  },
  '.cm-find-close': {
    fontSize: '16px',
  },
});

/** Плавающий поиск: ввод и вставка сразу выделяют совпадение и прокручивают к нему. */
export function findWidget(extra?: Omit<NonNullable<Parameters<typeof search>[0]>, 'createPanel' | 'top'>): Extension {
  return [
    search({
      top: true,
      ...extra,
      createPanel: (view) => new FindWidget(view),
    }),
    findWidgetTheme,
  ];
}

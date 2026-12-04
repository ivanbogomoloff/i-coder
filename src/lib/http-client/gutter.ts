import { GutterMarker, gutter, EditorView } from '@codemirror/view';
import { tr } from '../i18n';
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import type { HttpRequestBlock } from './types';

export type HttpGutterHandlers = {
  onRun: (startLine: number) => void;
  onCurl: (startLine: number) => void;
  onFetch: (startLine: number) => void;
};

let openMenu: HTMLElement | null = null;

function closeMenu() {
  openMenu?.remove();
  openMenu = null;
}

class ActionMarker extends GutterMarker {
  constructor(
    private startLine: number,
    private handlers: HttpGutterHandlers,
  ) {
    super();
  }

  eq(other: ActionMarker) {
    return this.startLine === other.startLine;
  }

  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'cm-http-actions';

    const run = document.createElement('button');
    run.type = 'button';
    run.className = 'cm-http-run';
    run.title = tr('modules.common.run');
    run.setAttribute('aria-label', tr('modules.common.run'));
    run.textContent = '▶';
    run.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
      this.handlers.onRun(this.startLine);
    };

    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'cm-http-more';
    more.title = tr('modules.common.more');
    more.setAttribute('aria-label', tr('modules.common.more'));
    more.textContent = '⋯';
    more.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (openMenu) {
        closeMenu();
        return;
      }
      const menu = document.createElement('div');
      menu.className = 'cm-http-menu';
      const curl = document.createElement('button');
      curl.type = 'button';
      curl.textContent = tr('modules.http.copyCurl');
      curl.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        closeMenu();
        this.handlers.onCurl(this.startLine);
      };
      const fetchBtn = document.createElement('button');
      fetchBtn.type = 'button';
      fetchBtn.textContent = tr('modules.http.copyFetch');
      fetchBtn.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        closeMenu();
        this.handlers.onFetch(this.startLine);
      };
      menu.append(curl, fetchBtn);
      const rect = more.getBoundingClientRect();
      menu.style.top = `${rect.bottom + 2}px`;
      menu.style.left = `${Math.max(4, rect.left)}px`;
      document.body.appendChild(menu);
      openMenu = menu;
      const onDoc = (ev: MouseEvent) => {
        if (ev.target instanceof Node && (menu.contains(ev.target) || more.contains(ev.target))) return;
        closeMenu();
        document.removeEventListener('mousedown', onDoc, true);
      };
      document.addEventListener('mousedown', onDoc, true);
    };

    wrap.append(run, more);
    return wrap;
  }
}

export function httpRequestGutter(
  getBlocks: () => HttpRequestBlock[],
  handlers: HttpGutterHandlers,
): Extension {
  return [
    gutter({
      class: 'cm-http-gutter',
      markers: (view) => {
        const builder = new RangeSetBuilder<GutterMarker>();
        const blocks = getBlocks();
        for (const b of blocks) {
          const line = view.state.doc.line(Math.min(b.startLine + 1, view.state.doc.lines));
          builder.add(line.from, line.from, new ActionMarker(b.startLine, handlers));
        }
        return builder.finish();
      },
      initialSpacer: () => new ActionMarker(-1, handlers),
    }),
    EditorView.domEventHandlers({
      scroll() {
        closeMenu();
        return false;
      },
    }),
    EditorView.baseTheme({
      '.cm-http-gutter': {
        width: '3.6rem',
        minWidth: '3.6rem',
      },
      '.cm-http-actions': {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '2px',
        height: '100%',
      },
      '.cm-http-run': {
        border: '0',
        background: 'transparent',
        color: '#166534',
        fontSize: '18px',
        lineHeight: '1',
        width: '1.5rem',
        height: '1.5rem',
        padding: '0',
        borderRadius: '5px',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      },
      '.cm-http-run:hover': {
        background: 'rgba(22, 101, 52, 0.18)',
        color: '#14532d',
      },
      '.cm-http-more': {
        border: '0',
        background: 'transparent',
        color: 'var(--fg-muted)',
        fontSize: '18px',
        lineHeight: '1',
        width: '1.35rem',
        height: '1.5rem',
        padding: '0',
        borderRadius: '5px',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      },
      '.cm-http-more:hover': {
        color: 'var(--fg)',
        background: 'var(--accent-muted, rgba(127,127,127,0.2))',
      },
    }),
  ];
}

/** Global menu styles (portal to body). */
if (typeof document !== 'undefined') {
  const id = 'cm-http-menu-style';
  if (!document.getElementById(id)) {
    const style = document.createElement('style');
    style.id = id;
    style.textContent = `
.cm-http-menu {
  position: fixed;
  z-index: 10000;
  display: flex;
  flex-direction: column;
  min-width: 9rem;
  padding: 4px;
  background: var(--bg-elevated, #1e1e1e);
  color: var(--fg, #eee);
  border: 1px solid var(--border, #444);
  border-radius: 6px;
  box-shadow: 0 6px 20px rgba(0,0,0,0.35);
}
.cm-http-menu button {
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  font-size: 12px;
  padding: 6px 8px;
  border-radius: 4px;
  cursor: pointer;
}
.cm-http-menu button:hover {
  background: var(--accent-muted, rgba(127,127,127,0.2));
}
`;
    document.head.appendChild(style);
  }
}

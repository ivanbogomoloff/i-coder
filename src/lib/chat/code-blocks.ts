import { marked, Renderer, type Tokens } from 'marked';
import { EditorState } from '@codemirror/state';
import { drawSelection, EditorView } from '@codemirror/view';
import { get } from 'svelte/store';
import { langForFence, extForFence } from '../editor/languages';
import { themeExtension, type EditorThemeId } from '../editor/themes';
import {
  getActiveFilePath,
  openFileTab,
  openFiles,
  updateFileContent,
} from '../fs/editor';
import { getWorkspace, refreshTreeDir, withFileBusy } from '../fs/store';
import { parentDirOf } from '../fs/tree-patch';
import { linkifyFileCitationsHtml } from './file-citations';
import { locale, tr } from '../i18n';
import { cachedMarkdownHtml } from '../markdown-cache';

const CM_HOST_CLASS = 'chat-code-cm';
const ENHANCED_ATTR = 'data-chat-code-enhanced';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fenceLangLabel(lang: string | undefined): string {
  const raw = (lang ?? '').trim();
  return raw || 'code';
}

function fenceLangClass(lang: string | undefined): string {
  const raw = (lang ?? '').trim().split(/\s+/)[0] ?? '';
  if (!raw) return '';
  return `language-${escapeHtml(raw)}`;
}

/** Custom marked renderer: fenced code → collapsed details + toolbar + pre/code. */
export function createChatCodeRenderer(): Renderer {
  const renderer = new Renderer();
  renderer.code = ({ text, lang, escaped }: Tokens.Code): string => {
    const body = text ? text.replace(/\n$/, '') + '\n' : '';
    const codeHtml = escaped ? body : escapeHtml(body);
    const langLabel = escapeHtml(fenceLangLabel(lang));
    const langClass = fenceLangClass(lang);
    const langAttr = escapeHtml((lang ?? '').trim().split(/\s+/)[0] ?? '');
    return (
      `<details class="chat-code" data-chat-code-lang="${langAttr}">` +
      `<summary class="chat-code-summary">` +
      `<span class="chat-code-lang">${langLabel}</span>` +
      `<span class="chat-code-actions">` +
      `<button type="button" class="chat-code-btn" data-chat-code-copy>${tr('chat.code.copy')}</button>` +
      `<button type="button" class="chat-code-btn" data-chat-code-insert>${tr('chat.code.insert')}</button>` +
      `</span>` +
      `</summary>` +
      `<div class="chat-code-body">` +
      `<pre><code${langClass ? ` class="${langClass}"` : ''}>${codeHtml}</code></pre>` +
      `</div>` +
      `</details>\n`
    );
  };
  return renderer;
}

const chatRenderer = createChatCodeRenderer();

/** Parse assistant markdown with collapsible fenced code blocks. */
export function renderChatMarkdown(text: string): string {
  const lang = get(locale);
  return cachedMarkdownHtml(
    'chat',
    text,
    () => {
      const html = String(
        marked.parse(text, {
          async: false,
          gfm: true,
          renderer: chatRenderer,
        }),
      );
      return linkifyFileCitationsHtml(html);
    },
    lang,
  );
}

export type EnhanceCodeBlocksHooks = {
  getActiveFilePath?: () => string | null;
  openFileTab?: (path: string) => Promise<void>;
  updateFileContent?: (path: string, content: string) => void;
  getOpenFileContent?: (path: string) => string | undefined;
  getWorkspace?: typeof getWorkspace;
  refreshTree?: () => void | Promise<void>;
  createSnippetPath?: (lang: string | undefined) => Promise<string>;
};

async function defaultCreateSnippetPath(lang: string | undefined): Promise<string> {
  const fs = getWorkspace();
  if (!fs) throw new Error(tr('chat.code.noOpenProject'));
  const ext = extForFence(lang);
  const base = `snippet${ext || '.txt'}`;
  if (!(await fs.exists(base))) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `snippet-${i}${ext || '.txt'}`;
    if (!(await fs.exists(candidate))) return candidate;
  }
  throw new Error(tr('chat.code.noFileName'));
}

function readCodeFromBlock(block: HTMLElement): string {
  const host = block.querySelector(`.${CM_HOST_CLASS}`) as HTMLElement | null;
  const view = host ? (cmViews.get(host) ?? null) : null;
  if (view) return view.state.doc.toString();
  const codeEl = block.querySelector('pre > code');
  return codeEl?.textContent ?? '';
}

function langFromBlock(block: HTMLElement): string | undefined {
  const attr = block.getAttribute('data-chat-code-lang');
  if (attr) return attr;
  const codeEl = block.querySelector('pre > code');
  const cls = codeEl?.className.match(/language-([^\s]+)/);
  return cls?.[1];
}

const cmViews = new WeakMap<HTMLElement, EditorView>();

function mountCodeMirror(
  body: HTMLElement,
  code: string,
  lang: string | undefined,
  themeId: EditorThemeId,
): EditorView {
  const pre = body.querySelector('pre');
  const host = document.createElement('div');
  host.className = CM_HOST_CLASS;
  if (pre) {
    pre.replaceWith(host);
  } else {
    body.appendChild(host);
  }

  const chatChrome = EditorView.theme({
    '&': {
      height: 'auto',
      maxHeight: '320px',
      fontSize: '12.5px',
      '--editor-font-size': '12.5px',
      '--editor-line-height': '19px',
      borderRadius: '0 0 6px 6px',
      overflow: 'hidden',
    },
    '.cm-scroller': {
      overflowX: 'hidden',
      overflowY: 'auto',
      maxHeight: '320px',
    },
    '.cm-content': {
      fontFamily: 'var(--font-mono)',
      padding: '0.5rem 0.65rem',
    },
    '&.cm-focused': {
      outline: 'none',
    },
  });

  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: code,
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ tabindex: '0' }),
        drawSelection(),
        themeExtension(themeId),
        chatChrome,
        langForFence(lang),
      ],
    }),
  });
  cmViews.set(host, view);
  return view;
}

function flashButton(btn: HTMLButtonElement, label: string) {
  const prev = btn.textContent;
  btn.textContent = label;
  btn.disabled = true;
  window.setTimeout(() => {
    btn.textContent = prev;
    btn.disabled = false;
  }, 1200);
}

function restorePreCode(host: HTMLElement, code: string, lang: string | undefined) {
  const pre = document.createElement('pre');
  const codeEl = document.createElement('code');
  const cls = fenceLangClass(lang);
  if (cls) codeEl.className = cls;
  codeEl.textContent = code;
  pre.appendChild(codeEl);
  host.replaceWith(pre);
}

/**
 * Wire toolbar buttons and optionally mount CodeMirror for completed messages.
 * Returns a disposer that destroys CM views and removes listeners.
 */
export function enhanceCodeBlocks(
  root: HTMLElement,
  themeId: EditorThemeId,
  complete: boolean,
  hooks: EnhanceCodeBlocksHooks = {},
): () => void {
  const views: EditorView[] = [];
  const enhancedBlocks: HTMLElement[] = [];
  const cleanups: Array<() => void> = [];

  const getPath = hooks.getActiveFilePath ?? getActiveFilePath;
  const openTab = hooks.openFileTab ?? openFileTab;
  const setContent = hooks.updateFileContent ?? updateFileContent;
  const getContent =
    hooks.getOpenFileContent ??
    ((path: string) => get(openFiles).find((f) => f.path === path)?.content);
  const workspace = hooks.getWorkspace ?? getWorkspace;
  const createPath = hooks.createSnippetPath ?? defaultCreateSnippetPath;

  const blocks = root.querySelectorAll<HTMLElement>('details.chat-code');
  for (const block of blocks) {
    const copyBtn = block.querySelector<HTMLButtonElement>('[data-chat-code-copy]');
    const insertBtn = block.querySelector<HTMLButtonElement>('[data-chat-code-insert]');

    const stopToggle = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };

    if (copyBtn) {
      const onCopy = async (e: Event) => {
        stopToggle(e);
        const code = readCodeFromBlock(block);
        try {
          await navigator.clipboard.writeText(code);
          flashButton(copyBtn, tr('chat.code.copied'));
        } catch {
          flashButton(copyBtn, tr('chat.code.error'));
        }
      };
      copyBtn.addEventListener('mousedown', stopToggle);
      copyBtn.addEventListener('click', onCopy);
      cleanups.push(() => {
        copyBtn.removeEventListener('mousedown', stopToggle);
        copyBtn.removeEventListener('click', onCopy);
      });
    }

    if (insertBtn) {
      const onInsert = async (e: Event) => {
        stopToggle(e);
        const code = readCodeFromBlock(block);
        if (!code) return;
        try {
          const active = getPath();
          if (active) {
            await openTab(active);
            const existing = getContent(active) ?? '';
            const next = existing.trimEnd() ? `${existing.trimEnd()}\n\n${code}` : code;
            setContent(active, next);
            flashButton(insertBtn, tr('chat.code.inserted'));
            return;
          }

          const fs = workspace();
          if (!fs) {
            flashButton(insertBtn, tr('chat.code.noProject'));
            return;
          }
          const lang = langFromBlock(block);
          const path = await createPath(lang);
          await withFileBusy(async () => {
            await fs.createFile(path, code);
            if (hooks.refreshTree) await hooks.refreshTree();
            else await refreshTreeDir(parentDirOf(path));
          });
          await openTab(path);
          flashButton(insertBtn, tr('chat.code.created'));
        } catch {
          flashButton(insertBtn, tr('chat.code.error'));
        }
      };
      insertBtn.addEventListener('mousedown', stopToggle);
      insertBtn.addEventListener('click', onInsert);
      cleanups.push(() => {
        insertBtn.removeEventListener('mousedown', stopToggle);
        insertBtn.removeEventListener('click', onInsert);
      });
    }

    if (complete && !block.hasAttribute(ENHANCED_ATTR)) {
      const body = block.querySelector<HTMLElement>('.chat-code-body');
      const codeEl = body?.querySelector('pre > code');
      if (body && codeEl) {
        const code = codeEl.textContent ?? '';
        const lang = langFromBlock(block);
        const view = mountCodeMirror(body, code, lang, themeId);
        views.push(view);
        block.setAttribute(ENHANCED_ATTR, '1');
        enhancedBlocks.push(block);
      }
    }
  }

  return () => {
    for (const v of views) {
      const host = v.dom.parentElement;
      const code = v.state.doc.toString();
      const block = host?.closest('details.chat-code') as HTMLElement | null;
      const lang = block ? langFromBlock(block) : undefined;
      v.destroy();
      if (host?.classList.contains(CM_HOST_CLASS)) {
        restorePreCode(host, code, lang);
      }
    }
    for (const block of enhancedBlocks) {
      block.removeAttribute(ENHANCED_ATTR);
    }
    for (const c of cleanups) c();
  };
}

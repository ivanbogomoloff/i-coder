import { Language, LanguageSupport, type Extension } from '@codemirror/language';
import { classHighlighter, highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { Marked, marked, type Tokens } from 'marked';
import { langForFence } from './editor/languages';
import { cachedMarkdownHtml } from './markdown-cache';
import { mermaidBlockHtml } from './plan/mermaid';

/** Render a single-line / inline markdown fragment (no wrapping block tags). */
export function renderInlineMarkdown(text: string): string {
  return String(marked.parseInline(text, { async: false, gfm: true }));
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function unescapeHtml(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function isMermaidLang(lang: string | undefined): boolean {
  const raw = (lang ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  return raw === 'mermaid';
}

function fenceLang(lang: string | undefined): string {
  return (lang ?? '').trim().split(/\s+/)[0] ?? '';
}

function languageFrom(ext: Extension): Language | null {
  if (ext instanceof LanguageSupport) return ext.language;
  if (ext instanceof Language) return ext;
  if (Array.isArray(ext)) {
    for (const item of ext) {
      const found = languageFrom(item);
      if (found) return found;
    }
  }
  return null;
}

/** classHighlighter has no function/tag classes. These ride along so calls and tag names get their own color. */
const previewExtras = tagHighlighter([
  { tag: tags.function(tags.variableName), class: 'tok-function' },
  { tag: tags.function(tags.definition(tags.variableName)), class: 'tok-function' },
  { tag: tags.function(tags.propertyName), class: 'tok-function' },
  { tag: tags.tagName, class: 'tok-tag' },
]);

const highlighters = [classHighlighter, previewExtras];

function highlightSource(source: string, lang: string | undefined): string {
  const language = languageFrom(langForFence(lang));
  if (!language || !source) return escapeHtml(source);
  let tree;
  try {
    tree = language.parser.parse(source);
  } catch {
    return escapeHtml(source);
  }
  let html = '';
  let pos = 0;
  highlightTree(tree, highlighters, (from, to, classes) => {
    if (!/^[\w\s-]+$/.test(classes)) return;
    if (from > pos) html += escapeHtml(source.slice(pos, from));
    const start = Math.max(from, pos);
    if (to > start) {
      html += `<span class="${classes}">${escapeHtml(source.slice(start, to))}</span>`;
      pos = to;
    }
  });
  if (pos < source.length) html += escapeHtml(source.slice(pos));
  return html;
}

function codeBlockHtml(token: Tokens.Code): string {
  if (isMermaidLang(token.lang)) return mermaidBlockHtml(token.text, token.escaped);
  const raw = token.escaped ? unescapeHtml(token.text) : token.text;
  const body = raw ? raw.replace(/\n$/, '') + '\n' : '';
  const lang = fenceLang(token.lang);
  const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
  return (
    `<div class="md-code">` +
    `<button type="button" class="md-code-copy" data-md-code-copy aria-label="Копировать">Копировать</button>` +
    `<pre><code${cls}>${highlightSource(body, lang)}</code></pre>` +
    `</div>\n`
  );
}

const previewMarked = new Marked();
previewMarked.use({
  renderer: {
    code(token: Tokens.Code): string {
      return codeBlockHtml(token);
    },
  },
});

/** Preview markdown. Mermaid fences stay `<pre class="mermaid">`; other fences are highlighted. */
export function renderMarkdown(text: string): string {
  return cachedMarkdownHtml('preview', text, () =>
    String(previewMarked.parse(text, { async: false, gfm: true })),
  );
}

<script lang="ts">
  import { tick } from 'svelte';
  import { t } from '../lib/i18n';
  import { ChevronDown, ChevronUp, X } from 'lucide-svelte';
  import { applyFindMarks, clearFindMarks, collectFindText, findTextRanges } from '../lib/dom-find';
  import { renderMarkdown } from '../lib/markdown';
  import {
    MARKDOWN_PREVIEW_DEBOUNCE_MS,
    reuseRenderedHtml,
  } from '../lib/markdown-cache';
  import { renderMermaidIn } from '../lib/plan/mermaid';
  import { ui } from '../lib/stores/app';
  import { isLightEditorTheme, normalizeEditorTheme } from '../lib/editor/themes';
  import type { PreviewKind } from '../lib/editor/languages';
  import MermaidZoomOverlay from './MermaidZoomOverlay.svelte';

  let {
    content,
    kind,
    scale = 1,
  }: {
    content: string;
    kind: PreviewKind;
    /** Множитель размера поверх шрифта редактора. */
    scale?: number;
  } = $props();

  let previewSource = $state<string | null>(null);
  $effect(() => {
    const src = content;
    if (previewSource === null || kind !== 'markdown') {
      previewSource = src;
      return;
    }
    if (src === previewSource) return;
    const timer = window.setTimeout(() => {
      previewSource = src;
    }, MARKDOWN_PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  });
  const nextHtml = $derived(
    kind === 'markdown' ? renderMarkdown(previewSource ?? content) : '',
  );
  let paintedHtml = $state('');
  const htmlContent = $derived(reuseRenderedHtml(paintedHtml, nextHtml));
  $effect.pre(() => {
    paintedHtml = htmlContent;
  });
  const lightTheme = $derived(isLightEditorTheme(normalizeEditorTheme($ui.editorTheme)));
  let previewRoot: HTMLDivElement | undefined = $state();
  let bodyEl: HTMLDivElement | undefined = $state();
  let findInput: HTMLInputElement | undefined = $state();
  let findOpen = $state(false);
  let query = $state('');
  let current = $state(0);
  let matchCount = $state(0);

  const counter = $derived.by(() => {
    if (matchCount === 0) return '0/0';
    const shown = Math.min(current, matchCount - 1) + 1;
    return `${shown}/${matchCount}`;
  });

  $effect(() => {
    if (kind !== 'markdown' || !bodyEl) return;
    void htmlContent;
    const handle = renderMermaidIn(bodyEl, !lightTheme);
    return () => handle.cancel();
  });

  $effect(() => {
    const root = bodyEl;
    if (!root || kind !== 'markdown') return;
    void htmlContent;
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const copyBtn = target.closest<HTMLButtonElement>('[data-md-code-copy]');
      if (copyBtn && root.contains(copyBtn)) {
        event.preventDefault();
        void copyCodeBlock(copyBtn);
      }
    };
    root.addEventListener('click', onClick);
    return () => root.removeEventListener('click', onClick);
  });

  $effect(() => {
    const root = previewRoot;
    if (!root) return;
    window.addEventListener('keydown', onWindowKey, true);
    return () => window.removeEventListener('keydown', onWindowKey, true);
  });

  function flashCopyButton(btn: HTMLButtonElement, label: string) {
    const prev = btn.textContent;
    btn.textContent = label;
    btn.disabled = true;
    window.setTimeout(() => {
      btn.textContent = prev;
      btn.disabled = false;
    }, 1200);
  }

  async function copyCodeBlock(btn: HTMLButtonElement) {
    const block = btn.closest('.md-code');
    const code = block?.querySelector('pre > code')?.textContent ?? '';
    try {
      await navigator.clipboard.writeText(code);
      flashCopyButton(btn, $t('editor.copied'));
    } catch {
      flashCopyButton(btn, $t('editor.error'));
    }
  }

  $effect(() => {
    const root = bodyEl;
    if (!root) return;
    const q = query;
    const open = findOpen;
    const index = current;
    void htmlContent;

    clearFindMarks(root, 'md-find');
    if (!open || !q) {
      if (matchCount !== 0) matchCount = 0;
      return;
    }
    const { text, spans } = collectFindText(
      root,
      (parent) => !!parent.closest('pre.mermaid, svg'),
    );
    const ranges = findTextRanges(text, q);
    const active = ranges.length === 0 ? 0 : index >= ranges.length ? 0 : index;
    applyFindMarks(spans, ranges, active, 'md-find', 'md-find-current');
    root.querySelector('mark.md-find-current')?.scrollIntoView({ block: 'center', inline: 'nearest' });
    if (matchCount !== ranges.length) matchCount = ranges.length;
    if (active !== index) current = active;
  });

  async function openFind() {
    findOpen = true;
    await tick();
    findInput?.focus();
    findInput?.select();
  }

  function closeFind() {
    findOpen = false;
  }

  function moveMatch(delta: number) {
    if (matchCount <= 0) return;
    current = (current + delta + matchCount) % matchCount;
  }

  function onQueryInput(event: Event) {
    query = (event.currentTarget as HTMLInputElement).value;
    current = 0;
  }

  function onFindKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault();
      moveMatch(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeFind();
    }
  }

  function onWindowKey(event: KeyboardEvent) {
    const root = previewRoot;
    if (!root) return;
    if (event.target instanceof Element && event.target.closest('.chat .list, .history-find')) return;
    const mod = (event.metaKey || event.ctrlKey) && !(event.metaKey && event.ctrlKey);
    if (mod && !event.altKey && !event.shiftKey && event.code === 'KeyF') {
      if (!shouldHandleFind(event, root)) return;
      event.preventDefault();
      event.stopPropagation();
      void openFind();
      return;
    }
    if (!findOpen) return;
    const next = event.key === 'F3' || (mod && !event.altKey && event.code === 'KeyG');
    if (!next || !shouldHandleFind(event, root)) return;
    event.preventDefault();
    event.stopPropagation();
    moveMatch(event.shiftKey ? -1 : 1);
  }

  const fg = $derived(lightTheme ? '#1f2328' : '#e6edf3');
  const muted = $derived(lightTheme ? '#656d76' : '#8b949e');
  const bg = $derived(lightTheme ? '#ffffff' : '#0d1117');
  const codeBg = $derived(lightTheme ? 'rgba(175,184,193,0.2)' : 'rgba(110,118,129,0.4)');
  const preBg = $derived(lightTheme ? '#f6f8fa' : '#161b22');
  const link = $derived(lightTheme ? '#0969da' : '#58a6ff');
  const border = $derived(lightTheme ? '#d0d7de' : '#30363d');
  const rowAlt = $derived(lightTheme ? '#f6f8fa' : '#161b22');
  const tokKeyword = $derived(lightTheme ? '#cf222e' : '#ff7b72');
  const tokString = $derived(lightTheme ? '#0a3069' : '#a5d6ff');
  const tokComment = $derived(lightTheme ? '#6e7781' : '#8b949e');
  const tokNumber = $derived(lightTheme ? '#0550ae' : '#79c0ff');
  const tokFunction = $derived(lightTheme ? '#8250df' : '#d2a8ff');
  const tokType = $derived(lightTheme ? '#953800' : '#ffa657');
  const tokTag = $derived(lightTheme ? '#116329' : '#7ee787');
  const findBg = $derived(lightTheme ? '#fff8c5' : '#bb8009');
  const findCurrent = $derived(lightTheme ? '#ffdf5d' : '#f2cc60');
  const findFg = '#1f2328';

  function typingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return !!target.closest('.cm-editor, input, textarea, select, [contenteditable="true"]');
  }

  function shouldHandleFind(event: KeyboardEvent, root: HTMLElement): boolean {
    const target = event.target;
    if (target instanceof Node && root.contains(target)) return true;
    const pane = root.closest('.pane');
    if (!pane?.classList.contains('focused')) return false;
    if (typingTarget(target)) return false;
    return true;
  }

</script>

<div
  class="md-preview"
  bind:this={previewRoot}
  style:--preview-fg={fg}
  style:--preview-muted={muted}
  style:--preview-bg={bg}
  style:--preview-code-bg={codeBg}
  style:--preview-pre-bg={preBg}
  style:--preview-link={link}
  style:--preview-border={border}
  style:--preview-row-alt={rowAlt}
  style:--tok-keyword={tokKeyword}
  style:--tok-string={tokString}
  style:--tok-comment={tokComment}
  style:--tok-number={tokNumber}
  style:--tok-function={tokFunction}
  style:--tok-type={tokType}
  style:--tok-tag={tokTag}
  style:--preview-find-bg={findBg}
  style:--preview-find-current={findCurrent}
  style:--preview-find-fg={findFg}
>
  {#if findOpen}
    <div class="md-find" role="search">
      <input
        bind:this={findInput}
        class="md-find-input"
        type="text"
        placeholder={$t('editor.find')}
        aria-label={$t('editor.find')}
        value={query}
        oninput={onQueryInput}
        onkeydown={onFindKeydown}
      />
      <span class="md-find-count" aria-live="polite">{counter}</span>
      <button
        class="md-find-btn"
        type="button"
        aria-label={$t('editor.preview.findPrevious')}
        title={$t('editor.preview.findPrevious')}
        disabled={matchCount === 0}
        onclick={() => moveMatch(-1)}
      >
        <ChevronUp size={14} />
      </button>
      <button
        class="md-find-btn"
        type="button"
        aria-label={$t('editor.preview.findNext')}
        title={$t('editor.preview.findNext')}
        disabled={matchCount === 0}
        onclick={() => moveMatch(1)}
      >
        <ChevronDown size={14} />
      </button>
      <button class="md-find-btn" type="button" aria-label={$t('editor.close')} title={$t('editor.close')} onclick={closeFind}>
        <X size={14} />
      </button>
    </div>
  {/if}
  <div
    class="markdown-body prose prose-sm max-w-none
           prose-headings:font-semibold prose-headings:text-[var(--preview-fg)]
           prose-p:text-[var(--preview-fg)] prose-li:text-[var(--preview-fg)]
           prose-strong:text-[var(--preview-fg)]
           prose-a:text-[var(--preview-link)]
           prose-code:text-[var(--preview-fg)]
           prose-code:before:content-none prose-code:after:content-none
           prose-code:font-[family-name:var(--editor-font,var(--font-mono))]
           prose-code:text-[0.85em] prose-code:font-normal
           prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded
           prose-code:bg-[var(--preview-code-bg)] prose-code:border prose-code:border-[var(--preview-border)]
           prose-pre:bg-[var(--preview-pre-bg)] prose-pre:border prose-pre:border-[var(--preview-border)]
           prose-pre:code:bg-transparent prose-pre:code:border-0 prose-pre:code:p-0 prose-pre:code:rounded-none
           {lightTheme ? '' : 'prose-invert'}"
    style:font-family="var(--editor-font, var(--font-mono))"
    style:font-size="calc(var(--editor-font-size, 13.5px) * {scale})"
    bind:this={bodyEl}
  >
    {@html htmlContent}
  </div>
  {#if kind === 'markdown'}
    <MermaidZoomOverlay root={bodyEl} />
  {/if}
</div>

<style>
  .md-preview {
    position: relative;
    height: 100%;
    overflow: auto;
    background: var(--preview-bg);
    color: var(--preview-fg);
    box-sizing: border-box;
  }

  .md-find {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.45rem clamp(1rem, 3vw, 2rem);
    background: var(--preview-bg);
    border-bottom: 1px solid var(--preview-border);
  }

  .md-find-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 1px solid var(--preview-border);
    border-radius: 6px;
    background: var(--preview-pre-bg);
    color: var(--preview-fg);
    padding: 0.25rem 0.5rem;
    font-size: 0.85rem;
  }

  .md-find-input:focus {
    outline: 2px solid var(--preview-link);
    outline-offset: 0;
  }

  .md-find-count {
    flex: 0 0 auto;
    min-width: 3rem;
    text-align: right;
    color: var(--preview-muted);
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }

  .md-find-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.6rem;
    height: 1.6rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--preview-fg);
  }

  .md-find-btn:hover:not(:disabled) {
    background: var(--preview-code-bg);
  }

  .md-find-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .markdown-body {
    max-width: 61rem;
    margin: 0 auto;
    padding: clamp(1rem, 3vw, 2rem);
    color: var(--preview-fg);
    font-family: var(--editor-font, var(--font-mono));
    font-size: var(--editor-font-size, 13.5px);
    line-height: 1.65;
    overflow-wrap: anywhere;
  }

  .markdown-body :global(pre),
  .markdown-body :global(code) {
    font-family: var(--editor-font, var(--font-mono));
  }

  .markdown-body :global(h1),
  .markdown-body :global(h2) {
    padding-bottom: 0.35em;
    border-bottom: 1px solid var(--preview-border);
  }

  .markdown-body :global(h1) {
    font-size: 1.8em;
  }

  .markdown-body :global(h2) {
    font-size: 1.4em;
  }

  .markdown-body :global(h3) {
    font-size: 1.15em;
  }

  .markdown-body :global(h1),
  .markdown-body :global(h2),
  .markdown-body :global(h3),
  .markdown-body :global(h4) {
    margin-top: 1.5em;
    margin-bottom: 0.7em;
    line-height: 1.3;
    color: var(--preview-fg);
  }

  .markdown-body :global(h1:first-child),
  .markdown-body :global(h2:first-child),
  .markdown-body :global(h3:first-child) {
    margin-top: 0;
  }

  .markdown-body :global(p),
  .markdown-body :global(ul),
  .markdown-body :global(ol),
  .markdown-body :global(blockquote),
  .markdown-body :global(pre),
  .markdown-body :global(table) {
    margin-top: 0;
    margin-bottom: 1em;
  }

  .markdown-body :global(li + li) {
    margin-top: 0.3em;
  }

  .markdown-body :global(a) {
    color: var(--preview-link);
    text-decoration: none;
  }

  .markdown-body :global(a:hover) {
    text-decoration: underline;
  }

  .markdown-body :global(blockquote) {
    margin-left: 0;
    padding: 0.1rem 1rem;
    color: var(--preview-muted);
    border-left: 0.25rem solid var(--preview-border);
  }

  .markdown-body :global(hr) {
    height: 1px;
    margin: 1.5rem 0;
    border: 0;
    background: var(--preview-border);
  }

  .markdown-body :global(:not(pre) > code) {
    color: var(--preview-fg);
    background: var(--preview-code-bg);
    border: 0;
  }

  .markdown-body :global(pre) {
    padding: 1rem;
    overflow: auto;
    color: var(--preview-fg);
    background: var(--preview-pre-bg);
    border: 1px solid var(--preview-border);
    border-radius: 8px;
  }

  .markdown-body :global(pre code span.tok-keyword) {
    color: var(--tok-keyword);
  }

  .markdown-body :global(pre code span.tok-string),
  .markdown-body :global(pre code span.tok-string2) {
    color: var(--tok-string);
  }

  .markdown-body :global(pre code span.tok-comment) {
    color: var(--tok-comment);
    font-style: italic;
  }

  .markdown-body :global(pre code span.tok-number) {
    color: var(--tok-number);
  }

  .markdown-body :global(pre code span.tok-typeName),
  .markdown-body :global(pre code span.tok-className) {
    color: var(--tok-type);
  }

  .markdown-body :global(pre code span.tok-function) {
    color: var(--tok-function);
  }

  .markdown-body :global(pre code span.tok-tag) {
    color: var(--tok-tag);
  }

  .markdown-body :global(mark.md-find) {
    background: var(--preview-find-bg);
    color: var(--preview-find-fg);
    border-radius: 2px;
    padding: 0;
    scroll-margin-top: 2.5rem;
    scroll-margin-bottom: 1rem;
  }

  .markdown-body :global(mark.md-find-current) {
    background: var(--preview-find-current);
  }

  .markdown-body :global(.md-code) {
    position: relative;
    margin-bottom: 1em;
  }

  .markdown-body :global(.md-code-copy) {
    position: absolute;
    top: 0.45rem;
    right: 0.45rem;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    padding: 0.2rem 0.5rem;
    border: 1px solid var(--preview-border);
    border-radius: 6px;
    background: var(--preview-bg);
    color: var(--preview-fg);
    font-size: 0.75rem;
    line-height: 1.2;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.12s ease;
  }

  .markdown-body :global(.md-code:hover .md-code-copy),
  .markdown-body :global(.md-code:focus-within .md-code-copy) {
    opacity: 1;
    pointer-events: auto;
  }

  @media (hover: none) {
    .markdown-body :global(.md-code-copy) {
      opacity: 1;
      pointer-events: auto;
    }
  }

  .markdown-body :global(.md-code-copy:hover) {
    background: var(--preview-code-bg);
  }

  .markdown-body :global(.md-code-copy:disabled) {
    opacity: 0.7;
    cursor: default;
  }

  .markdown-body :global(.md-code > pre) {
    margin-bottom: 0;
  }

  .markdown-body :global(.md-mermaid) {
    margin-bottom: 1em;
  }

  .markdown-body :global(pre.mermaid) {
    background: transparent;
    margin-bottom: 0;
  }

  .markdown-body :global(pre.mermaid svg) {
    display: block;
    max-width: 100%;
    height: auto;
  }

  .markdown-body :global(table) {
    width: max-content;
    max-width: 100%;
    display: block;
    overflow: auto;
    border-spacing: 0;
    border-collapse: collapse;
  }

  .markdown-body :global(th),
  .markdown-body :global(td) {
    padding: 0.45rem 0.75rem;
    border: 1px solid var(--preview-border);
  }

  .markdown-body :global(th) {
    font-weight: 600;
    background: var(--preview-pre-bg);
  }

  .markdown-body :global(tr:nth-child(2n)) {
    background: var(--preview-row-alt);
  }

  .markdown-body :global(input[type='checkbox']) {
    margin: 0 0.45em 0.2em 0;
    vertical-align: middle;
    accent-color: var(--preview-link);
  }

  .markdown-body :global(del) {
    color: var(--preview-muted);
  }

  .markdown-body :global(img) {
    max-width: 100%;
    border-radius: 6px;
  }
</style>

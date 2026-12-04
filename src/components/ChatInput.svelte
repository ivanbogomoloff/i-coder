<script lang="ts">
  import { tick } from 'svelte';
  import { get } from 'svelte/store';
  import { ui } from '../lib/stores/app';
  import { getAllFileTabPaths, showTab } from '../lib/fs/editor';
  import { getWorkspace, gitignoreStore } from '../lib/fs/store';
  import { prepareContextFile, containsPersonalData } from '../lib/llm/context-filter';
  import { openFileAtLine } from '../lib/editor/reveal';
  import { focusExistingPlanTab } from '../lib/stores/plan';
  import { focusMentionText } from '../lib/git/chat-focus';
  import {
    badgeLabel,
    chatComposer,
    mentionTitle,
    setComposerDraft,
    takePendingInserts,
    type ChatMention,
  } from '../lib/stores/composer';
  import type { UserMessagePart } from '../lib/types';
  import { bytesToDataUrl, isVisionImagePath } from '../lib/llm/vision-images';
  import { t } from '../lib/i18n';
  import {
    MAX_VISION_SOURCE_BYTES,
    prepareVisionImage,
    VisionImageTooLargeError,
  } from '../lib/llm/vision-resize';

  const MAX_IMAGES = 4;
  const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

  type PendingImage = { id: string; url: string };

  let {
    placeholder,
    onOpenFile,
    onSubmit,
    onConfirm,
    onToast,
  }: {
    placeholder?: string;
    onOpenFile: (path: string) => void;
    onSubmit: () => void;
    onConfirm: (msg: string) => Promise<boolean>;
    onToast?: (msg: string) => void;
  } = $props();

  let editorEl = $state<HTMLDivElement | null>(null);
  let menuEl = $state<HTMLUListElement | null>(null);
  let images = $state<PendingImage[]>([]);
  let filterQuery = $state('');
  let menuOpen = $state(false);
  let atRange: { node: Text; start: number; end: number } | null = null;
  let highlightIdx = $state(0);

  const fileTabs = $derived(getAllFileTabPaths($ui));

  const filtered = $derived(
    fileTabs
      .filter((p) => {
        const q = filterQuery.toLowerCase();
        if (!q) return true;
        const base = p.split('/').pop() ?? p;
        return p.toLowerCase().includes(q) || base.toLowerCase().includes(q);
      })
      .slice(0, 40),
  );

  function syncComposer() {
    if (!editorEl) {
      setComposerDraft('', []);
      return;
    }
    const { text, mentions, parts } = getPayload();
    const imageCount = parts.filter((p) => p.type === 'image').length;
    setComposerDraft(text, mentions, imageCount);
  }

  function closeMenu() {
    menuOpen = false;
    filterQuery = '';
    atRange = null;
  }

  function detectAtTrigger() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !editorEl) {
      closeMenu();
      return;
    }
    const range = sel.getRangeAt(0);
    if (!range.collapsed || !editorEl.contains(range.startContainer)) {
      closeMenu();
      return;
    }
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) {
      closeMenu();
      return;
    }
    const text = node.textContent ?? '';
    const offset = range.startOffset;
    const before = text.slice(0, offset);
    const match = before.match(/@([^\s@]*)$/);
    if (!match) {
      closeMenu();
      return;
    }
    const nextQuery = match[1] ?? '';
    const queryChanged = !menuOpen || nextQuery !== filterQuery;
    filterQuery = nextQuery;
    atRange = {
      node: node as Text,
      start: offset - match[0].length,
      end: offset,
    };
    if (queryChanged) highlightIdx = 0;
    const last = Math.max(0, filtered.length - 1);
    if (highlightIdx > last) highlightIdx = last;
    menuOpen = true;
  }

  function createBadgeEl(m: ChatMention): HTMLSpanElement {
    const badge = document.createElement('span');
    badge.className = 'mention-badge';
    badge.contentEditable = 'false';
    badge.dataset.path = m.path;
    if (m.kind) badge.dataset.kind = m.kind;
    if (m.kind === 'diff') {
      badge.dataset.base = m.base ?? '';
      badge.dataset.head = m.head ?? '';
      if (m.diffId) badge.dataset.diffId = m.diffId;
    }
    if (m.startLine != null) badge.dataset.start = String(m.startLine);
    if (m.endLine != null) badge.dataset.end = String(m.endLine);
    if (m.kind === 'terminal' || m.kind === 'http' || (m.kind === 'plan' && m.text != null)) {
      badge.dataset.text = m.text ?? '';
    }
    const label = document.createElement('span');
    label.className = 'mention-label';
    label.textContent = badgeLabel(m);
    badge.appendChild(label);
    badge.title = mentionTitle(m);
    badge.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openMention(m);
    });
    void refreshBadgeStatus(badge, m);
    return badge;
  }

  function openMention(m: ChatMention) {
    if (m.kind === 'http') return;
    if (m.kind === 'plan') {
      focusExistingPlanTab();
      return;
    }
    if (m.kind === 'compare') {
      showTab(m.path);
      return;
    }
    if (m.kind === 'diff' && m.diffId) {
      showTab(m.diffId);
      return;
    }
    openFileAtLine(m.path, onOpenFile, m.startLine, m.endLine);
  }

  async function refreshBadgeStatus(badge: HTMLSpanElement, m: ChatMention) {
    // Terminal and HTTP response text live in the badge itself; there is no file to check.
    if (m.kind === 'terminal' || m.kind === 'http' || m.kind === 'plan') return;
    if (m.kind === 'conflict') {
      // Текст бейджа строится из файла при отправке. Тут только проверяем, что файл ещё есть.
      const fs = getWorkspace();
      const exists = fs ? (await fs.entryKind(m.path).catch(() => null)) === 'file' : false;
      badge.classList.toggle('warn', !exists);
      if (!exists) badge.title = $t('chat.input.fileUnavailable', { title: mentionTitle(m) });
      return;
    }
    if (m.kind === 'diff' || m.kind === 'compare') {
      try {
        const text = await focusMentionText(m, true);
        badge.querySelector('.mention-warn')?.remove();
        badge.classList.remove('warn', 'ignored');
        badge.title = mentionTitle(m);
        if (text == null) return;
        if (!text) {
          badge.classList.add('warn', 'ignored');
          badge.title = m.kind === 'compare' ? $t('chat.input.compareClosed') : $t('chat.input.diffUnavailable', { path: m.path });
          return;
        }
        const prepared = prepareContextFile('focus.txt', text, { ru: true, gitignore: null });
        if (prepared.status === 'ok') return;
        badge.classList.add('warn');
        if (prepared.status === 'ignored') badge.classList.add('ignored');
        if (prepared.note) badge.title = `${mentionTitle(m)} — ${prepared.note}`;
      } catch {
        /* ignore */
      }
      return;
    }
    const fs = getWorkspace();
    if (!fs) return;
    try {
      if ((await fs.entryKind(m.path)) !== 'file') return;
      if (isVisionImagePath(m.path)) {
        badge.querySelector('.mention-warn')?.remove();
        badge.classList.remove('warn', 'ignored');
        badge.title = m.path;
        return;
      }
      const content =
        m.startLine != null && m.endLine != null
          ? await fs.readFile(m.path, m.startLine, m.endLine)
          : await fs.readFile(m.path);
      const prepared = prepareContextFile(m.path, content, {
        ru: true,
        gitignore: get(gitignoreStore),
      });
      badge.querySelector('.mention-warn')?.remove();
      badge.classList.remove('warn', 'ignored');
      if (prepared.status === 'ok') {
        badge.title =
          m.startLine != null && m.endLine != null
            ? `${m.path}:${m.startLine}-${m.endLine}`
            : m.path;
        return;
      }
      badge.classList.add('warn');
      if (prepared.status === 'ignored') badge.classList.add('ignored');
      badge.title = prepared.note
        ? `${m.path} — ${prepared.note}`
        : m.path;
      const warn = document.createElement('span');
      warn.className = 'mention-warn';
      warn.textContent = '⚠';
      warn.setAttribute('aria-hidden', 'true');
      badge.prepend(warn);
    } catch {
      /* ignore */
    }
  }

  function placeCaretAfter(node: Node) {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function rangeInEditor(range: Range): boolean {
    if (!editorEl) return false;
    return editorEl.contains(range.commonAncestorContainer);
  }

  /** Caret at the end of the chat field. Ignores a selection that lives in the code editor. */
  function caretAtEndOfEditor(): Range | null {
    if (!editorEl) return null;
    const sel = window.getSelection();
    if (!sel) return null;
    const range = document.createRange();
    range.selectNodeContents(editorEl);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    return range;
  }

  /** Insert badge at caret (or replace @query). Never mutates a selection outside this field. */
  export function insertMention(m: ChatMention) {
    if (!editorEl) return;

    const before = window.getSelection();
    const caretWasHere = !!before && before.rangeCount > 0 && rangeInEditor(before.getRangeAt(0));
    editorEl.focus();

    const sel = window.getSelection();
    let range: Range | null = null;
    if (atRange && editorEl.contains(atRange.node)) {
      range = document.createRange();
      range.setStart(atRange.node, atRange.start);
      range.setEnd(atRange.node, Math.min(atRange.end, atRange.node.length));
      range.deleteContents();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } else if (caretWasHere && sel && sel.rangeCount && rangeInEditor(sel.getRangeAt(0))) {
      range = sel.getRangeAt(0);
    } else {
      range = caretAtEndOfEditor();
    }

    if (!range || !rangeInEditor(range)) return;
    range.deleteContents();

    const badge = createBadgeEl(m);
    range.insertNode(badge);
    const space = document.createTextNode('\u00A0');
    badge.after(space);
    placeCaretAfter(space);
    closeMenu();
    syncComposer();
  }

  function finishPick(path: string) {
    insertMention({ path });
  }

  export function getPayload(): {
    text: string;
    mentions: ChatMention[];
    parts: UserMessagePart[];
  } {
    if (!editorEl) return { text: '', mentions: [], parts: [] };

    const parts: UserMessagePart[] = [];
    const mentions: ChatMention[] = [];
    const seen = new Set<string>();

    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const raw = (node.textContent ?? '').replace(/\u00A0/g, ' ');
        if (raw) parts.push({ type: 'text', text: raw });
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as HTMLElement;
      if (el.classList.contains('mention-badge')) {
        const path = el.dataset.path;
        if (!path) return;
        const startLine = el.dataset.start ? Number(el.dataset.start) : undefined;
        const endLine = el.dataset.end ? Number(el.dataset.end) : undefined;
        const kind =
          el.dataset.kind === 'diff' ||
          el.dataset.kind === 'compare' ||
          el.dataset.kind === 'conflict' ||
          el.dataset.kind === 'terminal' ||
          el.dataset.kind === 'http' ||
          el.dataset.kind === 'plan'
            ? el.dataset.kind
            : undefined;
        const mention: ChatMention = { path, startLine, endLine, kind };
        if (kind === 'diff') {
          mention.base = el.dataset.base ?? '';
          mention.head = el.dataset.head ?? '';
          if (el.dataset.diffId) mention.diffId = el.dataset.diffId;
        }
        if (kind === 'terminal' || kind === 'http' || (kind === 'plan' && el.dataset.text != null)) {
          mention.text = el.dataset.text ?? '';
        }
        parts.push({ type: 'mention', ...mention });
        // Text badges share one path, so the text must be part of the key.
        const key = `${kind ?? 'file'}:${path}:${mention.base ?? ''}:${mention.head ?? ''}:${mention.diffId ?? ''}:${startLine ?? ''}:${endLine ?? ''}:${mention.text ?? ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          mentions.push(mention);
        }
        return;
      }
      for (const child of Array.from(el.childNodes)) walk(child);
    };

    for (const child of Array.from(editorEl.childNodes)) walk(child);

    const text = parts
      .map((p) => (p.type === 'mention' ? badgeLabel(p) : p.type === 'text' ? p.text : ''))
      .join('')
      .replace(/\u00A0/g, ' ')
      .trim();

    for (const img of images) {
      parts.push({ type: 'image', url: img.url });
    }

    return { text, mentions, parts };
  }

  async function readPreparedDataUrl(file: File): Promise<string> {
    const type = file.type === 'image/jpg' ? 'image/jpeg' : file.type;
    const prepared = await prepareVisionImage(new Uint8Array(await file.arrayBuffer()), type);
    return bytesToDataUrl(prepared.bytes, prepared.mime);
  }

  async function addImageFiles(files: File[]) {
    const accepted: File[] = [];
    for (const file of files) {
      const type = file.type === 'image/jpg' ? 'image/jpeg' : file.type;
      if (!IMAGE_TYPES.has(type)) {
        onToast?.($t('chat.input.imageTypes'));
        continue;
      }
      if (file.size > MAX_VISION_SOURCE_BYTES) {
        onToast?.($t('chat.input.imageTooBig'));
        continue;
      }
      accepted.push(file);
    }
    if (!accepted.length) return;
    const room = MAX_IMAGES - images.length;
    if (room <= 0) {
      onToast?.($t('chat.input.imageLimit'));
      return;
    }
    const slice = accepted.slice(0, room);
    if (accepted.length > room) {
      onToast?.($t('chat.input.imageLimit'));
    }
    const next: PendingImage[] = [];
    for (const file of slice) {
      try {
        const url = await readPreparedDataUrl(file);
        if (!url.startsWith('data:image/')) continue;
        next.push({ id: crypto.randomUUID(), url });
      } catch (err) {
        onToast?.(
          err instanceof VisionImageTooLargeError ? err.message : $t('chat.input.imageReadFailed'),
        );
      }
    }
    if (!next.length) return;
    images = [...images, ...next];
    syncComposer();
  }

  function removeImage(id: string) {
    images = images.filter((img) => img.id !== id);
    syncComposer();
  }

  function onEditorPaste(e: ClipboardEvent) {
    const data = e.clipboardData;
    if (!data) return;
    e.preventDefault();
    const text = data.getData('text/plain');
    if (text) document.execCommand('insertText', false, text);
    const files: File[] = [];
    for (const item of data.items) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (files.length) void addImageFiles(files);
  }

  function onEditorBeforeInput(e: InputEvent) {
    if (e.inputType.startsWith('format')) e.preventDefault();
  }

  export function clear() {
    if (editorEl) editorEl.innerHTML = '';
    images = [];
    closeMenu();
    syncComposer();
  }

  export function setDraft(text: string) {
    if (!editorEl) return;
    editorEl.textContent = text;
    images = [];
    closeMenu();
    syncComposer();
  }

  export function insertSnippet(text: string) {
    if (!editorEl) return;
    editorEl.focus();
    const before = editorEl.textContent ?? '';
    const prefix = before.trim() ? '\n\n' : '';
    const block = `${prefix}${text.trim()}\n`;
    document.execCommand('insertText', false, block);
    if ((editorEl.textContent ?? '') === before) editorEl.append(document.createTextNode(block));
    syncComposer();
  }

  export function focus() {
    editorEl?.focus();
  }

  /** Validate personal-data heuristics, then call onSubmit. Used by Enter and parent send button. */
  export async function trySubmit() {
    const { text } = getPayload();
    if (containsPersonalData(text)) {
      const ok = await onConfirm($t('chat.input.pdConfirm'));
      if (!ok) return;
    }
    onSubmit();
  }

  function onEditorInput() {
    detectAtTrigger();
    syncComposer();
  }

  function onEditorKeydown(e: KeyboardEvent) {
    if (menuOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu();
        return;
      }
      if (filtered.length) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          highlightIdx = (highlightIdx + 1) % filtered.length;
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          highlightIdx = (highlightIdx - 1 + filtered.length) % filtered.length;
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          finishPick(filtered[highlightIdx]!);
          return;
        }
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void trySubmit();
    }
  }

  $effect(() => {
    if (!menuOpen) return;
    const idx = highlightIdx;
    void filtered.length;
    void tick().then(() => {
      menuEl?.querySelectorAll('.opt')[idx]?.scrollIntoView({ block: 'nearest' });
    });
  });

  $effect(() => {
    const pending = $chatComposer.pendingInserts;
    void $chatComposer.focusRequest;
    if (!pending.length) return;

    if (!$ui.rightVisible) {
      ui.update((u) => (u.rightVisible ? u : { ...u, rightVisible: true }));
      return;
    }

    const taken = takePendingInserts();
    if (!taken.length) return;

    void tick().then(() => {
      if (!editorEl) return;
      atRange = null;
      closeMenu();
      for (const m of taken) insertMention(m);
      editorEl.focus();
    });
  });
</script>

<div class="wrap">
  {#if menuOpen}
    <ul class="menu" role="listbox" bind:this={menuEl}>
      {#if !fileTabs.length}
        <li class="empty-opt">{$t('chat.input.mentionsOnlyOpen')}</li>
      {:else}
        {#each filtered as path, i (path)}
          <li
            class="opt"
            class:hi={i === highlightIdx}
            role="option"
            aria-selected={i === highlightIdx}
            onmousedown={(e) => {
              e.preventDefault();
              finishPick(path);
            }}
          >
            <span class="opt-name">{path.split('/').pop()}</span>
            <span class="opt-path">{path}</span>
          </li>
        {:else}
          <li class="empty-opt">{$t('chat.input.filesNotFound')}</li>
        {/each}
      {/if}
    </ul>
  {/if}

  {#if images.length}
    <div class="image-strip">
      {#each images as img (img.id)}
        <div class="image-thumb">
          <img src={img.url} alt={$t('chat.message.screenshot')} />
          <button type="button" class="image-remove" onclick={() => removeImage(img.id)} aria-label={$t('chat.input.removeImage')}>×</button>
        </div>
      {/each}
    </div>
  {/if}

  <div
    bind:this={editorEl}
    class="editor"
    contenteditable="true"
    role="textbox"
    tabindex="0"
    aria-multiline="true"
    spellcheck="false"
    autocorrect="off"
    autocapitalize="off"
    autocomplete="off"
    writingsuggestions="false"
    data-placeholder={placeholder ?? $t('chat.input.placeholder.agent')}
    data-privacy-hint={$t('chat.input.privacy')}
    oninput={onEditorInput}
    onkeydown={onEditorKeydown}
    onbeforeinput={onEditorBeforeInput}
    onpaste={onEditorPaste}
    onmouseup={() => detectAtTrigger()}
    onkeyup={() => detectAtTrigger()}
  ></div>
</div>

<style>
  .wrap {
    position: relative;
    width: 100%;
  }

  .image-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin-bottom: 0.4rem;
  }

  .image-thumb {
    position: relative;
    width: 4.5rem;
    height: 4.5rem;
  }

  .image-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    border-radius: 8px;
    border: 1px solid var(--border);
    display: block;
  }

  .image-remove {
    position: absolute;
    top: -0.35rem;
    right: -0.35rem;
    width: 1.15rem;
    height: 1.15rem;
    padding: 0;
    border-radius: 999px;
    line-height: 1;
    font-size: 0.85rem;
  }

  .editor {
    width: 100%;
    min-height: 4.5rem;
    max-height: 9rem;
    overflow-y: auto;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 0.6rem 0.7rem;
    outline: none;
    font-family: var(--chat-font, var(--font-sans, system-ui, sans-serif));
    font-size: var(--chat-font-size, 0.9rem);
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .editor:focus {
    border-color: var(--accent);
  }

  .editor:empty::before {
    content: attr(data-placeholder);
    display: block;
    color: var(--fg-muted);
    pointer-events: none;
  }

  .editor:empty::after {
    content: attr(data-privacy-hint);
    display: block;
    margin-top: 0.35rem;
    font-size: 0.75rem;
    line-height: 1.35;
    color: color-mix(in srgb, var(--fg-muted) 75%, transparent);
    white-space: normal;
    pointer-events: none;
  }

  .wrap :global(.mention-badge) {
    display: inline-flex;
    align-items: center;
    max-width: 100%;
    vertical-align: baseline;
    margin: 0 0.1rem;
    padding: 0.05rem 0.4rem;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--accent-muted);
    color: var(--fg);
    font-family: var(--font-mono);
    font-size: 0.75rem;
    line-height: 1.4;
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
  }

  .wrap :global(.mention-badge:hover) {
    border-color: var(--accent);
  }

  .wrap :global(.mention-badge.warn) {
    border-color: color-mix(in srgb, #c9a227 55%, var(--border));
    color: color-mix(in srgb, #c9a227 80%, var(--fg));
  }

  .wrap :global(.mention-badge.ignored) {
    opacity: 0.7;
    text-decoration: line-through;
  }

  .wrap :global(.mention-warn) {
    margin-right: 0.15rem;
    font-size: 0.65rem;
    line-height: 1;
  }

  .menu {
    position: absolute;
    left: 0;
    bottom: calc(100% + 0.35rem);
    z-index: 30;
    width: min(100%, 280px);
    max-height: 200px;
    overflow: auto;
    margin: 0;
    padding: 0.35rem;
    list-style: none;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: 10px;
    box-shadow: var(--shadow);
  }

  .opt {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    padding: 0.4rem 0.5rem;
    border-radius: 6px;
    cursor: pointer;
  }

  .opt:hover,
  .opt.hi {
    background: var(--bg-hover);
  }

  .opt-name {
    font-family: var(--font-mono);
    font-size: 0.8rem;
    color: var(--fg);
  }

  .opt-path {
    font-size: 0.7rem;
    color: var(--fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .empty-opt {
    padding: 0.5rem;
    font-size: 0.8rem;
    color: var(--fg-muted);
  }
</style>

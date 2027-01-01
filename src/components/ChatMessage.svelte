<script lang="ts">
  import { badgeLabel, mentionTitle, type ChatMention } from '../lib/stores/composer';
  import { showTab } from '../lib/fs/editor';
  import { openFileAtLine } from '../lib/editor/reveal';
  import { focusExistingPlanTab } from '../lib/stores/plan';
  import { ui } from '../lib/stores/app';
  import { isLightIdeTheme, normalizeIdeTheme } from '../lib/appearance';
  import { normalizeEditorTheme } from '../lib/editor/themes';
  import { enhanceCodeBlocks, renderChatMarkdown } from '../lib/chat/code-blocks';
  import { enhanceExistingFilePaths } from '../lib/chat/file-citations';
  import { splitAskAnswers } from '../lib/chat/answer-options';
  import { getWorkspace } from '../lib/fs/store';
  import { emitToast } from '../lib/toast';
  import { locale, t } from '../lib/i18n';
  import { reuseRenderedHtml } from '../lib/markdown-cache';
  import type { UserMessagePart } from '../lib/types';

  let {
    text,
    role,
    parts,
    onOpenFile,
    complete = true,
    onPickAnswer,
    answersDisabled = false,
  }: {
    text: string;
    role: 'user' | 'assistant';
    parts?: UserMessagePart[];
    onOpenFile?: (path: string) => void;
    /** When false (streaming), fenced code stays as plain <code>; when true, mount CodeMirror. */
    complete?: boolean;
    /** Ask mode: render `<answer>` tags as buttons and send the inner text. */
    onPickAnswer?: (text: string) => void;
    answersDisabled?: boolean;
  } = $props();

  let bodyEl: HTMLDivElement | undefined = $state();

  const answerSplit = $derived(
    role === 'assistant' && onPickAnswer ? splitAskAnswers(text) : { body: text, options: [] as string[] },
  );
  const nextHtml = $derived.by(() => {
    void $locale;
    return role === 'assistant' ? renderChatMarkdown(answerSplit.body) : '';
  });
  let paintedHtml = $state('');
  const htmlContent = $derived(reuseRenderedHtml(paintedHtml, nextHtml));
  $effect.pre(() => {
    paintedHtml = htmlContent;
  });
  const hasParts = $derived(!!parts?.length);
  const lightTheme = $derived(isLightIdeTheme(normalizeIdeTheme($ui.ideTheme)));
  const editorThemeId = $derived(normalizeEditorTheme($ui.editorTheme));

  const codeBg = $derived(lightTheme ? 'rgba(0,0,0,0.06)' : 'rgba(0,0,0,0.4)');
  const preBg = $derived(lightTheme ? 'rgba(0,0,0,0.04)' : 'rgba(0,0,0,0.5)');

  /** Raw href to put on the clipboard, or null when the click must not copy. */
  function chatLinkToCopy(raw: string | null): string | null {
    const href = raw?.trim() ?? '';
    if (!href || href.startsWith('#') || href.toLowerCase().startsWith('javascript:')) return null;
    return href;
  }

  async function copyChatLink(href: string) {
    try {
      await navigator.clipboard.writeText(href);
      emitToast($t('chat.message.linkCopied'));
    } catch {
      emitToast($t('chat.message.linkCopyFailed'));
    }
  }

  $effect(() => {
    if (role !== 'assistant' || !bodyEl) return;
    // Depend on rendered HTML, completion, and editor theme.
    void htmlContent;
    void complete;
    const themeId = editorThemeId;
    const open = onOpenFile;
    const host = bodyEl;
    for (const anchor of host.querySelectorAll('a')) {
      if (!anchor.getAttribute('title') && chatLinkToCopy(anchor.getAttribute('href'))) {
        anchor.title = $t('chat.message.copyLink');
      }
    }
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const cite = target?.closest?.('.file-cite');
      if (cite instanceof HTMLElement) {
        if (!open) return;
        const path = cite.dataset.path;
        if (!path) return;
        e.preventDefault();
        const start = Number(cite.dataset.start);
        const end = Number(cite.dataset.end);
        openFileAtLine(
          path,
          open,
          Number.isFinite(start) ? start : undefined,
          Number.isFinite(end) ? end : undefined,
        );
        return;
      }
      const anchor = target?.closest?.('a');
      if (!(anchor instanceof HTMLAnchorElement) || !host.contains(anchor)) return;
      e.preventDefault();
      const href = chatLinkToCopy(anchor.getAttribute('href'));
      if (href) void copyChatLink(href);
    };
    host.addEventListener('click', onClick);
    const disposeBlocks = enhanceCodeBlocks(host, themeId, complete);
    const disposePaths = enhanceExistingFilePaths(host, async (path) => {
      const fs = getWorkspace();
      if (!fs) return false;
      try {
        return await fs.exists(path);
      } catch {
        return false;
      }
    });
    return () => {
      host.removeEventListener('click', onClick);
      disposeBlocks();
      disposePaths();
    };
  });

  /** Terminal badges expand their text below the message; other badges open a file or tab. */
  let expandedTerminal = $state<Record<number, boolean>>({});

  function activate(part: Extract<UserMessagePart, { type: 'mention' }>, index: number) {
    if (part.kind === 'terminal' || part.kind === 'http') {
      expandedTerminal = { ...expandedTerminal, [index]: !expandedTerminal[index] };
      return;
    }
    if (part.kind === 'plan') {
      if (part.text && part.startLine == null) {
        expandedTerminal = { ...expandedTerminal, [index]: !expandedTerminal[index] };
        return;
      }
      focusExistingPlanTab();
      return;
    }
    openAt(part);
  }

  function openAt(part: Extract<UserMessagePart, { type: 'mention' }>) {
    const mention: ChatMention = part;
    if (mention.kind === 'compare') {
      showTab(mention.path);
      return;
    }
    if (mention.kind === 'diff' && mention.diffId) {
      showTab(mention.diffId);
      return;
    }
    if (!onOpenFile) return;
    openFileAtLine(part.path, onOpenFile, part.startLine, part.endLine);
  }
</script>

{#if role === 'user'}
  {#if hasParts}
    <p class="user-body">
      {#each parts! as part, i (i)}
        {#if part.type === 'mention'}
          <span
            class="mention-badge"
            role="link"
            tabindex="0"
            title={mentionTitle(part)}
            onclick={() => activate(part, i)}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                activate(part, i);
              }
            }}
          >
            {badgeLabel(part)}
          </span>
        {:else if part.type === 'image'}
          <img class="user-image" src={part.url} alt={$t('chat.message.screenshot')} />
        {:else}
          {part.text}
        {/if}
      {/each}
    </p>
    {#each parts! as part, i (i)}
      {#if part.type === 'mention' && (part.kind === 'terminal' || part.kind === 'http' || (part.kind === 'plan' && part.text)) && expandedTerminal[i]}
        <pre class="terminal-snippet">{part.text}</pre>
      {/if}
    {/each}
  {:else}
    <p class="user-body">{text}</p>
  {/if}
{:else}
  {#if answerSplit.body}
  <div
    bind:this={bodyEl}
    class="assistant-body prose prose-sm max-w-none
           prose-headings:font-semibold prose-headings:text-[var(--fg)]
           prose-p:text-[var(--fg)] prose-li:text-[var(--fg)]
           prose-strong:text-[var(--fg)]
           prose-a:text-[var(--accent-hover)]
           prose-code:text-[var(--fg)]
           prose-code:before:content-none prose-code:after:content-none
           prose-code:font-[family-name:var(--font-mono)]
           prose-code:text-[0.85em] prose-code:font-normal
           prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded
           prose-code:border prose-code:border-[var(--border)]
           prose-pre:border prose-pre:border-[var(--border)]
           prose-pre:code:bg-transparent prose-pre:code:border-0 prose-pre:code:p-0 prose-pre:code:rounded-none
           {lightTheme ? '' : 'prose-invert'}"
    style:--chat-code-bg={codeBg}
    style:--chat-pre-bg={preBg}
  >
    {@html htmlContent}
  </div>
  {/if}
  {#if answerSplit.options.length}
    <div class="answer-options">
      {#each answerSplit.options as option, i (`${i}:${option}`)}
        <button
          class="btn btn-ghost btn-sm answer-option"
          type="button"
          disabled={answersDisabled || !complete}
          onclick={() => onPickAnswer?.(option)}
        >
          {option}
        </button>
      {/each}
    </div>
  {/if}
{/if}

<style>
  .user-body,
  .assistant-body {
    font-family: var(--chat-font, var(--font-sans, system-ui, sans-serif));
    font-size: var(--chat-font-size, 0.875rem);
    max-width: 100%;
    min-width: 0;
    overflow-x: hidden;
    overflow-wrap: anywhere;
  }

  .answer-options {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.4rem;
    margin-top: 0.75rem;
    max-width: 100%;
  }

  .answer-option {
    width: 100%;
    height: auto;
    white-space: normal;
    text-align: left;
    justify-content: flex-start;
    border-radius: 10px;
  }

  .user-body {
    margin: 0;
    white-space: pre-wrap;
    line-height: 1.625;
  }

  .user-image {
    display: block;
    max-width: min(240px, 100%);
    max-height: 180px;
    margin: 0.35rem 0;
    border-radius: 8px;
    border: 1px solid var(--border);
    object-fit: contain;
  }

  .assistant-body {
    line-height: 1.625;
    white-space: normal;
  }

  .assistant-body :global(:not(pre) > code) {
    background: var(--chat-code-bg);
  }

  .assistant-body :global(pre) {
    background: var(--chat-pre-bg);
    max-width: 100%;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    overflow-x: hidden;
  }

  .assistant-body :global(details.chat-code) {
    margin: 0.5rem 0;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: color-mix(in srgb, var(--bg) 80%, var(--accent-muted));
    overflow: hidden;
  }

  .assistant-body :global(details.chat-code > summary.chat-code-summary) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    list-style: none;
    cursor: pointer;
    padding: 0.35rem 0.5rem;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--fg-muted);
    user-select: none;
  }

  .assistant-body :global(details.chat-code > summary.chat-code-summary::-webkit-details-marker) {
    display: none;
  }

  .assistant-body :global(.chat-code-lang) {
    font-family: var(--font-mono);
    text-transform: lowercase;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .assistant-body :global(.chat-code-lang)::before {
    content: '▸ ';
  }

  .assistant-body :global(details.chat-code[open] .chat-code-lang)::before {
    content: '▾ ';
  }

  .assistant-body :global(.chat-code-actions) {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    flex-shrink: 0;
  }

  .assistant-body :global(.chat-code-btn) {
    appearance: none;
    border: 1px solid var(--border);
    background: var(--bg-elevated, var(--bg));
    color: var(--fg);
    border-radius: 6px;
    padding: 0.15rem 0.45rem;
    font-size: 0.7rem;
    line-height: 1.3;
    cursor: pointer;
  }

  .assistant-body :global(.chat-code-btn:hover:not(:disabled)) {
    border-color: var(--accent);
  }

  .assistant-body :global(.chat-code-btn:disabled) {
    opacity: 0.7;
    cursor: default;
  }

  .assistant-body :global(.chat-code-body) {
    border-top: 1px solid var(--border);
  }

  .assistant-body :global(.chat-code-body pre) {
    margin: 0;
    border: 0;
    border-radius: 0;
    max-height: 320px;
    max-width: 100%;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    overflow-x: hidden;
    overflow-y: auto;
  }

  .assistant-body :global(.chat-code-cm) {
    font-size: 12.5px;
  }

  .assistant-body :global(.chat-code-cm),
  .assistant-body :global(.chat-code-cm .cm-content) {
    user-select: text;
    -webkit-user-select: text;
  }

  .assistant-body :global(code:has(> .file-cite:only-child)) {
    padding: 0;
    border: 0;
    background: none;
  }

  .assistant-body :global(button.file-cite) {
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
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .assistant-body :global(button.file-cite:hover) {
    border-color: var(--accent);
  }

  .mention-badge {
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
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .mention-badge:hover {
    border-color: var(--accent);
  }

  .terminal-snippet {
    max-height: 240px;
    overflow-x: hidden;
    overflow-y: auto;
    margin: 6px 0 0;
    padding: 8px 10px;
    border-radius: 6px;
    background: rgba(0, 0, 0, 0.25);
    font-family: monospace;
    font-size: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>

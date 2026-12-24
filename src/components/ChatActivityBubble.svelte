<script lang="ts">
  import { ChevronDown, ChevronUp, Copy } from 'lucide-svelte';
  import type { Component } from 'svelte';
  import { t } from '../lib/i18n';
  import {
    ACTIVITY_PREVIEW_LINES,
    type DiffPreviewRow,
  } from '../lib/chat/activity-bubble';
  import { editorThemeChrome, normalizeEditorTheme } from '../lib/editor/themes';
  import { ui } from '../lib/stores/app';
  import ChatHighlightedCode from './ChatHighlightedCode.svelte';

  let {
    title,
    titleHint = '',
    added = 0,
    deleted = 0,
    code = '',
    language = 'txt',
    path = '',
    diffRows = [],
    output = '',
    status = '',
    canExpand = false,
    headerActionLabel = '',
    headerActionIcon = false,
    time = '',
    timeTitle = '',
    icon,
    iconTitle = '',
    onTitle,
    onHeaderAction,
    onDiff,
  }: {
    title: string;
    titleHint?: string;
    added?: number;
    deleted?: number;
    code?: string;
    language?: string;
    path?: string;
    diffRows?: DiffPreviewRow[];
    output?: string;
    status?: string;
    canExpand?: boolean;
    headerActionLabel?: string;
    headerActionIcon?: boolean;
    time?: string;
    timeTitle?: string;
    icon?: Component;
    iconTitle?: string;
    onTitle?: () => void;
    onHeaderAction?: () => void;
    onDiff?: () => void;
  } = $props();

  let expanded = $state(false);
  const codeExpanded = $derived(expanded || !canExpand);
  const shownRows = $derived(
    expanded ? diffRows : diffRows.filter((row) => row.kind !== 'meta').slice(0, ACTIVITY_PREVIEW_LINES),
  );
  const shownOutput = $derived.by(() => {
    if (!output) return '';
    if (expanded) return output;
    return output.split('\n').slice(0, Math.max(2, ACTIVITY_PREVIEW_LINES - 2)).join('\n');
  });
  const editorChrome = $derived(editorThemeChrome(normalizeEditorTheme($ui.editorTheme)));
  const hasBody = $derived(!!(diffRows.length || code || status || output));
</script>

<article class="activity-bubble" class:expanded class:header-only={!hasBody}>
  <header class="bubble-head">
    {#if icon}
      {@const Icon = icon}
      <span class="bubble-icon" title={iconTitle || title} aria-hidden="true">
        <Icon size={14} />
      </span>
    {/if}
    {#if onTitle}
      <button class="bubble-title" type="button" title={titleHint || title} onclick={onTitle}>
        {title}
      </button>
    {:else}
      <span class="bubble-title plain" title={titleHint || title}>{title}</span>
    {/if}
    {#if added || deleted}
      <span class="bubble-stats">
        {#if added}<span class="added">+{added}</span>{/if}
        {#if deleted}<span class="deleted">−{deleted}</span>{/if}
      </span>
    {/if}
    {#if time}
      <time class="bubble-time" title={timeTitle || time}>{time}</time>
    {/if}
    <span class="bubble-actions">
      {#if onDiff}
        <button class="bubble-btn" type="button" onclick={onDiff}>
          {$t('chat.activity.showDiff')}
        </button>
      {/if}
      {#if onHeaderAction && headerActionLabel}
        {#if headerActionIcon}
          <button
            class="bubble-icon-btn"
            type="button"
            title={headerActionLabel}
            aria-label={headerActionLabel}
            onclick={onHeaderAction}
          >
            <Copy size={14} />
          </button>
        {:else}
          <button class="bubble-btn" type="button" onclick={onHeaderAction}>
            {headerActionLabel}
          </button>
        {/if}
      {/if}
    </span>
  </header>
  {#if hasBody}
    <div
      class="bubble-body"
      class:clipped={canExpand && !expanded}
      style:background={editorChrome.background}
      style:color={editorChrome.foreground}
      style:--bubble-editor-bg={editorChrome.background}
      style:--bubble-editor-fg={editorChrome.foreground}
      style:--bubble-editor-muted={editorChrome.muted}
    >
      {#if diffRows.length}
        <div class="bubble-diff" aria-label={title}>
          {#each shownRows as row, i (`${row.kind}:${row.line ?? i}:${row.text}`)}
            <div class="diff-row" data-kind={row.kind}>
              <span class="diff-no">{row.kind === 'meta' ? '' : (row.line ?? '')}</span>
              <span class="diff-mark">{row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : row.kind === 'meta' ? '' : ' '}</span>
              <span class="diff-text">{row.kind === 'meta' ? row.text : row.text}</span>
            </div>
          {/each}
        </div>
      {:else if code}
        <ChatHighlightedCode {code} {language} {path} expanded={codeExpanded} />
      {/if}
      {#if status}
        <p class="bubble-status">{status}</p>
      {/if}
      {#if shownOutput}
        <pre class="bubble-output">{shownOutput}</pre>
      {/if}
    </div>
  {/if}
  {#if hasBody && canExpand}
    <button
      class="bubble-expand"
      type="button"
      aria-expanded={expanded}
      aria-label={expanded ? $t('chat.activity.collapseBubble') : $t('chat.activity.expandBubble')}
      onclick={() => (expanded = !expanded)}
    >
      {#if expanded}
        <ChevronUp size={14} />
      {:else}
        <ChevronDown size={14} />
      {/if}
    </button>
  {/if}
</article>

<style>
  .activity-bubble {
    margin: 0.3rem 0 0;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: color-mix(in srgb, var(--bg) 78%, #000 8%);
    overflow: hidden;
    color: var(--fg);
  }

  .bubble-head {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    min-width: 0;
    padding: 0.35rem 0.55rem;
    border-bottom: 1px solid var(--border);
    font-size: 0.75rem;
  }

  .activity-bubble.header-only .bubble-head {
    border-bottom: 0;
  }

  .bubble-icon {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .bubble-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 0;
    border: 0;
    background: none;
    color: var(--fg);
    font: inherit;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }

  .bubble-title.plain {
    cursor: default;
  }

  .bubble-stats {
    display: inline-flex;
    gap: 0.3rem;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }

  .bubble-time {
    flex-shrink: 0;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
    font-size: 0.7rem;
    font-weight: 500;
    white-space: nowrap;
  }

  .added {
    color: #3fb950;
  }

  .deleted {
    color: #f85149;
  }

  .bubble-actions {
    margin-left: auto;
    display: inline-flex;
    gap: 0.3rem;
    flex-shrink: 0;
  }

  .bubble-btn {
    appearance: none;
    border: 1px solid var(--border);
    background: var(--bg-elevated, var(--bg));
    color: var(--fg);
    border-radius: 6px;
    padding: 0.12rem 0.45rem;
    font-size: 0.7rem;
    line-height: 1.3;
    cursor: pointer;
  }

  .bubble-btn:hover {
    border-color: var(--accent);
  }

  .bubble-icon-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.4rem;
    height: 1.4rem;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .bubble-icon-btn:hover {
    color: var(--fg);
    background: color-mix(in srgb, var(--fg) 8%, transparent);
  }

  .bubble-body {
    min-width: 0;
    background: var(--bubble-editor-bg, var(--bg));
    color: var(--bubble-editor-fg, var(--fg));
  }

  .bubble-body.clipped {
    max-height: 132px;
    overflow: hidden;
  }

  .bubble-status {
    margin: 0;
    padding: 0.25rem 0.55rem 0;
    color: var(--bubble-editor-muted, var(--fg-muted));
    font-size: 0.78rem;
  }

  .bubble-status:last-child {
    padding-bottom: 0.35rem;
  }

  .bubble-diff {
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 19px;
  }

  .diff-row {
    display: grid;
    grid-template-columns: 2.2rem 1rem minmax(0, 1fr);
    gap: 0.15rem;
    padding: 0 0.4rem;
  }

  .diff-row[data-kind='add'] {
    background: color-mix(in srgb, #3fb950 18%, transparent);
  }

  .diff-row[data-kind='del'] {
    background: color-mix(in srgb, #f85149 18%, transparent);
  }

  .diff-row[data-kind='meta'] {
    color: var(--bubble-editor-muted, var(--fg-muted));
  }

  .diff-no,
  .diff-mark {
    color: var(--bubble-editor-muted, var(--fg-muted));
    text-align: right;
  }

  .diff-text {
    color: var(--bubble-editor-fg, var(--fg));
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .bubble-output {
    margin: 0;
    padding: 0.35rem 0.55rem 0.45rem;
    border-top: 1px solid color-mix(in srgb, var(--bubble-editor-fg, var(--fg)) 18%, transparent);
    color: var(--bubble-editor-muted, var(--fg-muted));
    font-family: var(--font-mono);
    font-size: 0.72rem;
    line-height: 1.4;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .bubble-expand {
    display: flex;
    width: 100%;
    align-items: center;
    justify-content: center;
    padding: 0.15rem 0;
    border: 0;
    border-top: 1px solid var(--border);
    background: color-mix(in srgb, var(--bg) 88%, var(--accent-muted));
    color: var(--fg-muted);
    cursor: pointer;
  }

  .bubble-expand:hover {
    color: var(--fg);
  }
</style>

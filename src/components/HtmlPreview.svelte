<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../lib/i18n';
  import { openFiles } from '../lib/fs/editor';
  import { beginHtmlPreview } from '../lib/fs/preview';
  import {
    PREVIEW_ERROR_LIST_LIMIT,
    previewErrorEventFromMessage,
    previewErrorLabel,
    type PreviewPageError,
  } from '../lib/fs/preview-errors';
  import { fsStore, getWorkspace } from '../lib/fs/store';

  let {
    path,
    onOpenLocation,
    onOpenNewTab,
  }: {
    path: string;
    onOpenLocation: (path: string, line: number) => void;
    onOpenNewTab?: () => void;
  } = $props();

  let frame = $state<HTMLIFrameElement | null>(null);
  let url = $state('');
  let status = $state($t('editor.preview.loading'));
  let errors = $state<PreviewPageError[]>([]);
  let truncated = $state(false);

  const dirty = $derived($openFiles.some((file) => file.path === path && file.dirty));

  const sandbox =
    'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads';

  function reload() {
    errors = [];
    truncated = false;
    const win = frame?.contentWindow;
    if (!win) return;
    try {
      win.location.reload();
    } catch {
      const src = frame?.src;
      if (frame && src) frame.src = src;
    }
  }

  function onMessage(event: MessageEvent) {
    if (event.origin !== window.location.origin) return;
    if (!frame || event.source !== frame.contentWindow) return;
    const parsed = previewErrorEventFromMessage(event.data);
    if (!parsed) return;
    if (parsed.type === 'reset') {
      errors = [];
      truncated = false;
      return;
    }
    if (errors.length >= PREVIEW_ERROR_LIST_LIMIT) {
      truncated = true;
      return;
    }
    errors = [...errors, parsed.error];
  }

  onMount(() => {
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });

  $effect(() => {
    const current = path;
    const fs = $fsStore ? getWorkspace() : null;
    let released = false;
    let release = () => {};
    url = '';
    errors = [];
    truncated = false;
    if (!fs) {
      status = $t('editor.preview.noProject');
      return;
    }
    status = $t('editor.preview.loading');
    void beginHtmlPreview(fs, current)
      .then((session) => {
        if (released) {
          session.release();
          return;
        }
        release = session.release;
        url = session.url;
      })
      .catch((error: unknown) => {
        if (released) return;
        status = error instanceof Error ? error.message : $t('editor.preview.openFailed');
      });
    return () => {
      released = true;
      release();
    };
  });

  let sawDirty = false;
  let dirtyBefore = false;

  $effect(() => {
    const isDirty = $openFiles.some((file) => file.path === path && file.dirty);
    if (!sawDirty) {
      sawDirty = true;
      dirtyBefore = isDirty;
      return;
    }
    if (dirtyBefore && !isDirty && url) reload();
    dirtyBefore = isDirty;
  });
</script>

<div class="html-preview">
  <div class="bar">
    <button type="button" onclick={reload} disabled={!url}>{$t('editor.preview.reload')}</button>
    {#if onOpenNewTab}
      <button type="button" onclick={onOpenNewTab}>{$t('editor.openNewTab')}</button>
    {/if}
    {#if dirty}
      <span class="note">{$t('editor.preview.saved')}</span>
    {/if}
  </div>
  {#if url}
    <iframe
      bind:this={frame}
      class="frame"
      title={$t('editor.preview.frameTitle', { name: path.split('/').pop() ?? path })}
      src={url}
      {sandbox}
    ></iframe>
  {:else}
    <div class="status">{status}</div>
  {/if}
  {#if errors.length > 0}
    <div class="errors">
      <div class="errors-head">{$t('editor.preview.errors', { count: `${errors.length}${truncated ? '+' : ''}` })}</div>
      {#each errors as error, index (index)}
        {@const label = previewErrorLabel(error)}
        {#if error.path}
          <button type="button" class="row" onclick={() => onOpenLocation(error.path, error.lineno)}>
            <span class="msg">{error.message}</span>
            {#if label}<span class="loc">{label}</span>{/if}
          </button>
        {:else}
          <div class="row">
            <span class="msg">{error.message}</span>
          </div>
        {/if}
      {/each}
      {#if truncated}
        <p class="more">{$t('editor.preview.errorsMore')}</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .html-preview {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }

  .bar {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    flex: 0 0 auto;
    padding: 0.25rem 0.5rem;
    border-bottom: 1px solid var(--border);
  }

  .bar button {
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--fg);
    border-radius: 4px;
    padding: 0.15rem 0.55rem;
    cursor: pointer;
    font: inherit;
  }

  .bar button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .note {
    color: var(--fg-muted);
    font-size: 0.85rem;
  }

  .frame {
    flex: 1 1 auto;
    min-height: 0;
    width: 100%;
    border: 0;
    background: #fff;
  }

  .status {
    flex: 1 1 auto;
    display: grid;
    place-items: center;
    padding: 1rem;
    color: var(--fg-muted);
    text-align: center;
  }

  .errors {
    flex: 0 1 auto;
    max-height: 38%;
    overflow: auto;
    border-top: 1px solid var(--border);
    background: var(--bg-elevated);
  }

  .errors-head {
    padding: 0.3rem 0.6rem;
    color: var(--danger, #e06c75);
    font-size: 0.85rem;
  }

  .row {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.1rem;
    width: 100%;
    margin: 0;
    padding: 0.35rem 0.6rem;
    border: 0;
    border-top: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    text-align: left;
    font: inherit;
  }

  button.row {
    cursor: pointer;
  }

  button.row:hover {
    background: color-mix(in srgb, var(--fg) 6%, transparent);
  }

  .msg {
    white-space: pre-wrap;
    word-break: break-word;
  }

  .loc {
    color: var(--fg-muted);
    font-size: 0.8rem;
  }

  .more {
    margin: 0;
    padding: 0.35rem 0.6rem;
    color: var(--fg-muted);
  }
</style>

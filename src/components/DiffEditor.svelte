<script lang="ts">
  import { t } from '../lib/i18n';
  import { diffTabs } from '../lib/git/diff-tab';
  import { diffChatMention } from '../lib/git/chat-focus';
  import { mountDiffView } from '../lib/git/diff-view';
  import { appendMention } from '../lib/stores/composer';
  import { ui } from '../lib/stores/app';
  import type { DiffViewMode } from '../lib/types';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import DiffModeToggle from './DiffModeToggle.svelte';
  import LoadStatus from './LoadStatus.svelte';

  let { id }: { id: string } = $props();

  let host = $state<HTMLDivElement | null>(null);
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  const doc = $derived($diffTabs[id] ?? null);

  function openMenu(event: MouseEvent) {
    event.preventDefault();
    menuX = event.clientX;
    menuY = event.clientY;
    menuOpen = true;
  }

  const menuItems = $derived.by((): MenuItem[] => [
    {
      id: 'add-chat',
      label: $t('editor.addToChat'),
      disabled: !doc || !!doc.loading,
      onclick: () => {
        const current = doc;
        if (!current || current.loading) return;
        appendMention(diffChatMention(current));
        menuOpen = false;
      },
    },
  ]);

  function setMode(mode: DiffViewMode) {
    ui.update((cur) => ({ ...cur, diffViewMode: mode }));
  }

  // См. CompareFile: примитивы через $derived, иначе любой ui.update пересоздаёт diff.
  const mode = $derived($ui.diffViewMode);
  const theme = $derived($ui.editorTheme);

  $effect(() => {
    const parent = host;
    const current = doc;
    if (!parent || !current || current.loading || current.error) return;
    return mountDiffView(parent, {
      path: current.path,
      before: current.before,
      after: current.after,
      mode,
      theme,
    });
  });
</script>

<div class="diff-host" oncontextmenucapture={openMenu}>
  <ContextMenu open={menuOpen} x={menuX} y={menuY} items={menuItems} onClose={() => (menuOpen = false)} />
  {#if !doc || doc.loading}
    <LoadStatus />
  {:else if doc.error}
    <p class="diff-status">{doc.error}</p>
  {:else}
    <div class="bar">
      <DiffModeToggle mode={$ui.diffViewMode} onChange={setMode} />
    </div>
    <div class="diff-view" class:inline={$ui.diffViewMode === 'inline'} bind:this={host}></div>
  {/if}
</div>

<style>
  .diff-host,
  .diff-view {
    height: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .diff-status {
    margin: 0;
    padding: 1rem 1.1rem;
    color: var(--fg-muted);
    font-size: 0.9rem;
  }

  .bar {
    display: flex;
    justify-content: flex-end;
    flex-shrink: 0;
    padding: 0.3rem 0.6rem;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }

  .diff-view {
    flex: 1 1 auto;
  }

  .diff-view.inline :global(.cm-editor) {
    height: 100%;
    flex: 1 1 auto;
  }

  .diff-view.inline :global(.cm-scroller) {
    overflow: auto;
  }

  .diff-view :global(.cm-mergeView) {
    flex: 1 1 auto;
    height: 100% !important;
    min-height: 0;
    width: 100%;
    min-width: 0;
    overflow: auto;
  }

  .diff-view :global(.cm-mergeViewEditors) {
    width: 100%;
    min-width: 0;
    min-height: 100%;
    align-items: stretch;
  }

  .diff-view :global(.cm-mergeViewEditor) {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .diff-view :global(.cm-mergeView .cm-editor),
  .diff-view :global(.cm-mergeView .cm-scroller) {
    flex: 1 0 auto;
    height: auto !important;
    min-height: 100% !important;
  }

  .diff-view:not(.inline) :global(.cm-merge-a .cm-changedText),
  .diff-view:not(.inline) :global(.cm-merge-b .cm-changedText),
  .diff-view:not(.inline) :global(.cm-deletedChunk .cm-deletedText) {
    background: none !important;
  }

  /* Встроенный режим: без зелёного подчёркивания добавленного текста. */
  .diff-view.inline :global(.cm-merge-b .cm-changedText) {
    background: none !important;
  }
</style>

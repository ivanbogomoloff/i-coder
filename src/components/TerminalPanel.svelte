<script lang="ts">
  import { get } from 'svelte/store';
  import { Plus, Terminal, X } from 'lucide-svelte';
  import { ui } from '../lib/stores/app';
  import { fsStore } from '../lib/fs/store';
  import { appendMention } from '../lib/stores/composer';
  import { normalizeTerminalHeight } from '../lib/stores/persist';
  import { isDesktop } from '../lib/platform/detect';
  import {
    activeTerminalId,
    attachTerminal,
    closeTerminal,
    fitTerminal,
    openTerminal,
    terminalTabs,
  } from '../lib/terminal/sessions';
  import { openConsole } from '../lib/terminal/console';
  import { terminalChatMention, terminalMenuItems } from '../lib/terminal/selection-mention';
  import ContextMenu from './ContextMenu.svelte';
  import ConsoleView from './ConsoleView.svelte';
  import { t } from '../lib/i18n';

  const desktop = isDesktop();

  /** Local folder path, or null for cloud (IndexedDB) projects that have no folder on disk. */
  const rootPath = $derived.by<string | null>(() => {
    const fs = $fsStore;
    return fs && 'rootPath' in fs && typeof fs.rootPath === 'string' ? fs.rootPath : null;
  });

  const activeTab = $derived($terminalTabs.find((t) => t.id === $activeTerminalId) ?? null);
  const isConsole = $derived(activeTab?.kind === 'console');
  const ptyTabs = $derived($terminalTabs.filter((tab) => tab.kind !== 'console'));

  let openError = $state('');

  // Right-click menu. The selection is read when the menu opens, before any click clears it.
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuSelection = $state('');

  function openTerminalMenu(x: number, y: number, selection: string) {
    menuX = x;
    menuY = y;
    menuSelection = selection;
    menuOpen = true;
  }

  async function copySelection(text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      console.warn('terminal copy', e);
    }
  }

  const menuItems = $derived(
    terminalMenuItems(menuSelection, {
      onCopy: (text) => {
        menuOpen = false;
        void copySelection(text);
      },
      onAddToChat: (text) => {
        menuOpen = false;
        appendMention(terminalChatMention(text));
      },
    }),
  );

  function terminalHostMeasurable(node: HTMLElement): boolean {
    if (node.clientWidth <= 0 || node.clientHeight <= 0) return false;
    return getComputedStyle(node).visibility !== 'hidden';
  }

  // xterm.open needs a measurable host. Inactive panes stay in the DOM (visibility)
  // and attach the first time they are actually shown.
  function mountTerminal(node: HTMLElement, id: string) {
    let detach: (() => void) | null = null;
    const tryAttach = () => {
      if (detach || !terminalHostMeasurable(node)) return;
      detach = attachTerminal(id, node, { onContextMenu: openTerminalMenu });
    };
    tryAttach();
    const resize = new ResizeObserver(() => tryAttach());
    resize.observe(node);
    const classes = new MutationObserver(() => tryAttach());
    classes.observe(node, { attributes: true, attributeFilter: ['class'] });
    return {
      destroy() {
        resize.disconnect();
        classes.disconnect();
        detach?.();
      },
    };
  }

  $effect(() => {
    const visible = $ui.terminalVisible;
    const id = $activeTerminalId;
    const consoleTab = $terminalTabs.find((tab) => tab.id === id)?.kind === 'console';
    if (!visible || !id || consoleTab) return;
    const frame = requestAnimationFrame(() => fitTerminal(id));
    return () => cancelAnimationFrame(frame);
  });

  async function newPty() {
    if (!rootPath) return;
    openError = '';
    try {
      await openTerminal({ kind: 'user', cwd: rootPath });
    } catch (e) {
      openError = e instanceof Error ? e.message : String(e);
    }
  }

  function newConsole() {
    openError = '';
    openConsole();
  }

  function newTab() {
    if (desktop) void newPty();
    else newConsole();
  }

  function hidePanel() {
    ui.update((u) => ({ ...u, terminalVisible: false }));
  }

  // Desktop: open the first shell once the panel is visible and the folder is known.
  // Read the tab list once so closing the last tab does not immediately create another.
  $effect(() => {
    if (!desktop) return;
    if (!$ui.terminalVisible) return;
    const root = rootPath;
    if (root && get(terminalTabs).length === 0) void newPty();
  });

  // Web: open one console when the panel is shown and none exist.
  $effect(() => {
    if (desktop) return;
    if (!$ui.terminalVisible) return;
    if (get(terminalTabs).length === 0) openConsole();
  });

  let dragging = false;
  let dragStartY = 0;
  let dragStartHeight = 0;

  function onHandleDown(e: PointerEvent) {
    dragging = true;
    dragStartY = e.clientY;
    dragStartHeight = $ui.terminalHeight;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onHandleMove(e: PointerEvent) {
    if (!dragging) return;
    const height = normalizeTerminalHeight(dragStartHeight + (dragStartY - e.clientY));
    ui.update((u) => ({ ...u, terminalHeight: height }));
  }

  function onHandleUp(e: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    const target = e.currentTarget as HTMLElement;
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
  }

  function onHandleKey(e: KeyboardEvent) {
    const step = e.shiftKey ? 40 : 10;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      ui.update((u) => ({ ...u, terminalHeight: normalizeTerminalHeight(u.terminalHeight + step) }));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      ui.update((u) => ({ ...u, terminalHeight: normalizeTerminalHeight(u.terminalHeight - step) }));
    }
  }

  const canAdd = $derived(desktop ? !!rootPath : true);
  const addTitle = $derived(desktop ? $t('modules.terminal.newTerminal') : $t('modules.terminal.newConsole'));
</script>

<section class="terminal-panel" aria-label={desktop ? $t('modules.terminal.terminal') : $t('modules.terminal.console')}>
  <ContextMenu
    open={menuOpen}
    x={menuX}
    y={menuY}
    items={menuItems}
    onClose={() => (menuOpen = false)}
  />
  <div
    class="resize-handle"
    role="slider"
    aria-orientation="vertical"
    aria-label={$t('modules.terminal.height')}
    aria-valuemin={120}
    aria-valuemax={800}
    aria-valuenow={$ui.terminalHeight}
    tabindex="0"
    onpointerdown={onHandleDown}
    onpointermove={onHandleMove}
    onpointerup={onHandleUp}
    onpointercancel={onHandleUp}
    onkeydown={onHandleKey}
  ></div>

  <div class="body">
    <div class="view">
      {#each ptyTabs as tab (tab.id)}
        <div class="view-pane" class:off={tab.id !== $activeTerminalId} use:mountTerminal={tab.id}></div>
      {/each}
      {#if isConsole && $activeTerminalId}
        <div class="view-pane console-host">
          {#key $activeTerminalId}
            <ConsoleView tabId={$activeTerminalId} />
          {/key}
        </div>
      {/if}
    </div>

    {#if !$terminalTabs.length || !$activeTerminalId}
      <div class="placeholder">
        {#if desktop && !rootPath}
          {$t('modules.terminal.folderOnly')}
        {:else if openError}
          {openError}
        {:else if desktop}
          {$t('modules.terminal.noneOpen')}
        {:else}
          {$t('modules.terminal.noConsoles')}
        {/if}
      </div>
    {/if}

    <aside class="tabs">
      <div class="tabs-head">
        <button
          type="button"
          class="icon-btn"
          title={addTitle}
          aria-label={addTitle}
          disabled={!canAdd}
          onclick={newTab}
        >
          <Plus size={14} />
        </button>
        <button type="button" class="icon-btn" title={$t('modules.terminal.hide')} aria-label={$t('modules.terminal.hide')} onclick={hidePanel}>
          <X size={14} />
        </button>
      </div>
      <ul class="tab-list">
        {#each $terminalTabs as tab (tab.id)}
          <li class="tab" class:active={tab.id === $activeTerminalId}>
            <button
              type="button"
              class="tab-main"
              title={tab.kind === 'console' ? tab.title : tab.cwd}
              onclick={() => activeTerminalId.set(tab.id)}
            >
              <Terminal size={12} />
              <span class="tab-title">{tab.title}</span>
            </button>
            <button type="button" class="icon-btn small" aria-label={$t('modules.terminal.closeTab', { title: tab.title })} onclick={() => void closeTerminal(tab.id)}>
              <X size={11} />
            </button>
          </li>
        {/each}
      </ul>
    </aside>
  </div>
</section>

<style>
  .terminal-panel {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border-top: 1px solid var(--border);
    background: var(--bg-elevated);
    overflow: hidden;
  }

  .resize-handle {
    flex: 0 0 4px;
    cursor: row-resize;
    background: transparent;
  }
  .resize-handle:hover,
  .resize-handle:focus-visible {
    background: var(--border);
  }

  .body {
    flex: 1;
    display: flex;
    min-height: 0;
    position: relative;
  }

  .view {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--bg-elevated);
  }

  .view-pane {
    position: absolute;
    inset: 0;
    z-index: 1;
    min-width: 0;
    min-height: 0;
    padding: 4px 0 0 8px;
    background: var(--bg-elevated);
  }

  .view-pane.off {
    visibility: hidden;
    pointer-events: none;
    z-index: 0;
  }

  .console-host {
    padding: 0;
    display: flex;
    flex-direction: column;
  }

  .placeholder {
    position: absolute;
    left: 12px;
    top: 12px;
    right: 200px;
    opacity: 0.7;
    font-size: 13px;
    pointer-events: none;
  }

  .tabs {
    width: 180px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    border-left: 1px solid var(--border);
    min-height: 0;
  }

  .tabs-head {
    display: flex;
    justify-content: flex-end;
    gap: 2px;
    padding: 4px;
    border-bottom: 1px solid var(--border);
  }

  .tab-list {
    list-style: none;
    margin: 0;
    padding: 4px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .tab {
    display: flex;
    align-items: center;
    gap: 4px;
    border-radius: 6px;
  }
  .tab.active {
    background: var(--bg-hover, rgba(127, 127, 127, 0.15));
  }

  .tab-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }

  .tab-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  .icon-btn:hover:not(:disabled) {
    background: var(--bg-hover, rgba(127, 127, 127, 0.15));
  }
  .icon-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .icon-btn.small {
    width: 18px;
    height: 18px;
    opacity: 0.6;
  }

  @media (max-width: 960px) {
    .body {
      flex-direction: column;
    }

    .view {
      min-height: 0;
    }

    .tabs {
      order: -1;
      width: auto;
      flex-direction: row;
      align-items: center;
      border-left: 0;
      border-bottom: 1px solid var(--border);
    }

    .tabs-head {
      flex-shrink: 0;
      border-bottom: 0;
    }

    .tab-list {
      flex: 1;
      flex-direction: row;
      min-width: 0;
      overflow-x: auto;
      overflow-y: hidden;
    }

    .tab {
      flex-shrink: 0;
    }

    .placeholder {
      top: 2.75rem;
      right: 12px;
    }
  }
</style>

<script lang="ts">
  import { ChevronDown, ChevronUp, MessageSquare } from 'lucide-svelte';
  import type { ConflictNavInfo } from '../lib/merge/conflict-extension';
  import { t } from '../lib/i18n';

  let {
    info,
    onPrev,
    onNext,
    onChat,
    onAcceptCurrent,
    onAcceptIncoming,
  }: {
    info: ConflictNavInfo;
    onPrev: () => void;
    onNext: () => void;
    onChat: () => void;
    onAcceptCurrent: () => void;
    onAcceptIncoming: () => void;
  } = $props();
</script>

<div class="conflict-nav" role="toolbar" aria-label={$t('modules.git.conflictsNav')}>
  <span class="pos">
    {#if info.total}
      {$t('modules.common.position', { current: info.index, total: info.total })}
    {:else}
      {$t('modules.git.noConflicts')}
    {/if}
  </span>
  <button
    class="nav-btn"
    type="button"
    title={$t('modules.git.prevConflictTitle')}
    aria-label={$t('modules.git.prevConflict')}
    disabled={!info.total}
    onclick={onPrev}
  >
    <ChevronUp size={14} />
  </button>
  <button
    class="nav-btn"
    type="button"
    title={$t('modules.git.nextConflictTitle')}
    aria-label={$t('modules.git.nextConflict')}
    disabled={!info.total}
    onclick={onNext}
  >
    <ChevronDown size={14} />
  </button>
  <button
    class="action-btn"
    type="button"
    title={$t('modules.git.acceptCurrentTitle')}
    disabled={!info.total}
    onclick={onAcceptCurrent}
  >
    {$t('modules.git.acceptCurrent')}
  </button>
  <button
    class="action-btn"
    type="button"
    title={$t('modules.git.acceptIncomingTitle')}
    disabled={!info.total}
    onclick={onAcceptIncoming}
  >
    {$t('modules.git.acceptIncoming')}
  </button>
  <button
    class="action-btn chat-btn"
    type="button"
    title={$t('modules.git.conflictChatTitle')}
    disabled={!info.total}
    onclick={onChat}
  >
    <MessageSquare size={14} />
    <span>{$t('modules.git.resolveInChat')}</span>
  </button>
</div>

<style>
  .conflict-nav {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    flex-wrap: wrap;
    gap: 0.35rem;
    width: 100%;
    box-sizing: border-box;
    padding: 0.3rem 0.65rem;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--fg);
    font-size: 0.78rem;
  }

  .pos {
    font-family: var(--font-mono, ui-monospace, monospace);
    color: var(--fg-muted);
    margin-right: 0.25rem;
  }

  .nav-btn {
    display: grid;
    place-items: center;
    width: 1.6rem;
    height: 1.6rem;
    padding: 0;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
  }

  .nav-btn:hover:not(:disabled),
  .action-btn:hover:not(:disabled) {
    background: var(--bg-hover);
  }

  .nav-btn:disabled,
  .action-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .action-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.25rem 0.55rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    cursor: pointer;
    white-space: nowrap;
  }

  .chat-btn {
    margin-left: auto;
  }
</style>

<script lang="ts">
  import { Filter, X } from 'lucide-svelte';
  import { t } from '../lib/i18n';

  let {
    value = $bindable(''),
    input = $bindable<HTMLInputElement | null>(null),
  }: {
    value?: string;
    input?: HTMLInputElement | null;
  } = $props();

  function clear() {
    value = '';
    input?.focus();
  }
</script>

<div class="tree-filter" oncontextmenu={(e) => e.stopPropagation()}>
  <Filter size={14} aria-hidden="true" />
  <input
    bind:this={input}
    type="search"
    placeholder={$t('editor.tree.filter')}
    aria-label={$t('editor.tree.filter')}
    autocomplete="off"
    spellcheck="false"
    autocorrect="off"
    autocapitalize="off"
    writingsuggestions="false"
    bind:value
  />
  {#if value}
    <button class="tree-filter-clear" type="button" title={$t('editor.tree.clear')} aria-label={$t('editor.tree.clearFilter')} onclick={clear}>
      <X size={14} />
    </button>
  {/if}
</div>

<style>
  .tree-filter {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    margin: 0 0.35rem 0.25rem;
    padding: 0 0.4rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
  }

  .tree-filter:focus-within {
    border-color: var(--accent-hover, var(--accent));
  }

  .tree-filter > :global(svg) {
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .tree-filter input {
    flex: 1;
    min-width: 0;
    padding: 0.35rem 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.8rem;
  }

  .tree-filter input::-webkit-search-cancel-button {
    display: none;
  }

  .tree-filter-clear {
    display: grid;
    flex-shrink: 0;
    place-items: center;
    width: 1.35rem;
    height: 1.35rem;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .tree-filter-clear:hover {
    background: var(--bg-hover);
    color: var(--fg);
  }
</style>

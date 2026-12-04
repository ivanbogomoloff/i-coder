<script lang="ts">
  import { ChevronDown } from 'lucide-svelte';
  import { tick } from 'svelte';
  import { t } from '../lib/i18n';

  let {
    label,
    value,
    names,
    onChange,
  }: {
    label: string;
    value: string;
    names: string[];
    onChange: (name: string) => void;
  } = $props();

  const LIMIT = 80;

  let open = $state(false);
  let query = $state('');
  let highlight = $state(0);
  let root = $state<HTMLDivElement | null>(null);
  let inputEl = $state<HTMLInputElement | null>(null);
  let popStyle = $state('');

  const filtered = $derived.by(() => {
    const needle = query.trim().toLowerCase();
    const matches = needle ? names.filter((name) => name.toLowerCase().includes(needle)) : names;
    return matches;
  });
  const visible = $derived(filtered.slice(0, LIMIT));

  function place() {
    const rect = root?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.max(rect.width, 220);
    const left = Math.min(rect.left, window.innerWidth - width - 8);
    popStyle = `top:${rect.bottom + 4}px;left:${Math.max(8, left)}px;width:${width}px;`;
  }

  async function show() {
    query = '';
    const index = names.indexOf(value);
    highlight = index >= 0 && index < LIMIT ? index : 0;
    open = true;
    await tick();
    place();
    inputEl?.focus();
  }

  function close() {
    open = false;
  }

  function pick(name: string) {
    close();
    if (name !== value) onChange(name);
  }

  function onInputKey(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!visible.length) return;
      highlight = Math.min(visible.length - 1, highlight + 1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      highlight = Math.max(0, highlight - 1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const name = visible[highlight];
      if (name) pick(name);
    }
  }

  function onWindowPointerDown(event: PointerEvent) {
    if (!open || !root) return;
    const target = event.target;
    if (target instanceof Node && root.contains(target)) return;
    close();
  }

  $effect(() => {
    if (!open) return;
    const onScroll = () => place();
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  });
</script>

<svelte:window onpointerdown={onWindowPointerDown} />

<div class="branch" bind:this={root}>
  <button
    type="button"
    class="branch-btn"
    aria-label={label}
    aria-haspopup="listbox"
    aria-expanded={open}
    title={value}
    onclick={() => (open ? close() : void show())}
  >
    <span class="branch-name">{value}</span>
    <ChevronDown size={14} />
  </button>
  {#if open}
    <div class="branch-pop" style={popStyle}>
      <input
        bind:this={inputEl}
        bind:value={query}
        class="branch-search"
        type="text"
        placeholder={$t('modules.git.branchSearch')}
        aria-label={label}
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-controls="branch-list"
        autocomplete="off"
        spellcheck="false"
        oninput={() => (highlight = 0)}
        onkeydown={onInputKey}
      />
      <ul id="branch-list" class="branch-list" role="listbox">
        {#each visible as name, i (name)}
          <li role="presentation">
            <button
              type="button"
              class="branch-option"
              class:current={name === value}
              class:active={i === highlight}
              role="option"
              aria-selected={name === value}
              onmouseenter={() => (highlight = i)}
              onclick={() => pick(name)}
            >
              {name}
            </button>
          </li>
        {:else}
          <li class="branch-empty">{$t('modules.git.noBranchMatch')}</li>
        {/each}
        {#if filtered.length > LIMIT}
          <li class="branch-empty">{$t('modules.git.branchLimit', { limit: LIMIT })}</li>
        {/if}
      </ul>
    </div>
  {/if}
</div>

<style>
  .branch {
    position: relative;
    display: inline-flex;
    min-width: 0;
    max-width: 11rem;
  }

  .branch-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    width: 100%;
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    font-size: 0.78rem;
    line-height: 1.2;
    padding: 0.28rem 0.45rem 0.28rem 0.55rem;
    cursor: pointer;
  }

  .branch-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: left;
  }

  .branch-btn :global(svg) {
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .branch-pop {
    position: fixed;
    z-index: 80;
    display: flex;
    flex-direction: column;
    max-height: min(320px, 60vh);
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated);
    box-shadow: var(--shadow);
    overflow: hidden;
  }

  .branch-search {
    border: 0;
    border-bottom: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.8rem;
    padding: 0.45rem 0.6rem;
    outline: none;
  }

  .branch-list {
    list-style: none;
    margin: 0;
    padding: 0.2rem;
    overflow: auto;
  }

  .branch-option {
    display: block;
    width: 100%;
    border: 0;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.78rem;
    text-align: left;
    padding: 0.32rem 0.45rem;
    border-radius: 6px;
    cursor: pointer;
  }

  .branch-option.current {
    color: var(--accent);
  }

  .branch-option.active,
  .branch-option:hover {
    background: var(--bg-hover, rgba(127, 127, 127, 0.12));
  }

  .branch-empty {
    padding: 0.4rem 0.5rem;
    color: var(--fg-muted);
    font-size: 0.75rem;
  }
</style>

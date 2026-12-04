<script lang="ts">
  import { createPopover, melt } from '@melt-ui/svelte';
  import { Check, ChevronDown } from 'lucide-svelte';
  import { onDestroy, untrack } from 'svelte';
  import { writable } from 'svelte/store';

  export type HoverMenuOption = { id: string; label: string; mark?: string };

  let {
    label,
    options,
    value,
    ariaLabel,
    variant = 'mode',
    pulse = false,
    placement = 'top-start',
    onSelect,
  }: {
    label: string;
    options: HoverMenuOption[];
    value: string;
    ariaLabel: string;
    variant?: 'mode' | 'model' | 'session';
    pulse?: boolean;
    placement?: 'top-start' | 'bottom-start' | 'left-start';
    onSelect: (id: string) => void;
  } = $props();

  const open = writable(false);
  let closeTimer: ReturnType<typeof setTimeout> | null = null;

  const {
    elements: { trigger, content },
    states: { open: menuOpen },
  } = createPopover({
    open,
    preventScroll: false,
    disableFocusTrap: true,
    openFocus: null,
    closeFocus: null,
    positioning: { placement: untrack(() => placement), gutter: 6 },
  });

  function cancelClose() {
    if (closeTimer != null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  }

  function show() {
    cancelClose();
    open.set(true);
  }

  function scheduleClose() {
    cancelClose();
    closeTimer = setTimeout(() => open.set(false), 150);
  }

  function pick(id: string) {
    onSelect(id);
    cancelClose();
    open.set(false);
  }

  onDestroy(cancelClose);
</script>

<div class="hover-menu" class:model={variant === 'model'} class:session={variant === 'session'}>
  <button
    type="button"
    class="hover-menu-trigger"
    class:pulse
    use:melt={$trigger}
    aria-label={ariaLabel}
    onpointerenter={show}
    onpointerleave={scheduleClose}
  >
    <span class="hover-menu-value">{label}</span>
    <span class="hover-menu-chevron" aria-hidden="true"><ChevronDown size={14} /></span>
  </button>
  {#if $menuOpen}
    <div
      class="hover-menu-panel"
      use:melt={$content}
      onpointerenter={show}
      onpointerleave={scheduleClose}
    >
      {#each options as opt (opt.id)}
        <button
          type="button"
          class="hover-menu-option"
          class:selected={opt.id === value}
          aria-pressed={opt.id === value}
          title={opt.label}
          onclick={() => pick(opt.id)}
        >
          <span>{opt.label}</span>
          {#if opt.mark}
            <span class="hover-menu-mark">{opt.mark}</span>
          {/if}
          {#if opt.id === value}
            <Check size={14} aria-hidden="true" />
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .hover-menu {
    position: relative;
    min-width: 0;
    max-width: 8.5rem;
    flex: 0 1 auto;
  }

  .hover-menu-trigger {
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.35rem;
    max-width: 100%;
    box-sizing: border-box;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0.3rem 0.55rem;
    outline: none;
    text-align: left;
    cursor: pointer;
    color: var(--fg);
    font-size: 0.8rem;
  }

  .hover-menu-trigger:focus,
  .hover-menu-trigger[data-state='open'] {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-muted);
  }

  .hover-menu-trigger.pulse {
    animation: mode-switch-pulse 0.6s ease-in-out 3;
  }

  @keyframes mode-switch-pulse {
    0%,
    100% {
      box-shadow: 0 0 0 0 transparent;
    }
    50% {
      box-shadow: 0 0 0 3px var(--accent-muted);
      background: var(--accent-muted);
      color: var(--fg);
    }
  }

  .hover-menu-value {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hover-menu-chevron {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .hover-menu-panel {
    z-index: 80;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-width: 7.5rem;
    max-width: 16rem;
    max-height: 240px;
    overflow: auto;
    padding: 0.25rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated, var(--bg));
    box-shadow: var(--shadow);
    outline: none;
  }

  .hover-menu-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    width: 100%;
    padding: 0.4rem 0.5rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    font-size: 0.8rem;
    text-align: left;
  }

  .hover-menu.session {
    width: 8rem;
    max-width: 8rem;
    flex: 0 0 8rem;
  }

  .hover-menu.session:hover,
  .hover-menu.session:focus-within {
    width: 16rem;
    max-width: 16rem;
    flex-basis: 16rem;
  }

  .hover-menu-mark {
    flex-shrink: 0;
    color: var(--fg-muted);
    font-size: 0.72rem;
  }

  .hover-menu-option span:not(.hover-menu-mark) {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hover-menu-option:hover,
  .hover-menu-option.selected {
    background: var(--accent-muted);
  }
</style>

<script lang="ts" generics="T extends string">
  import { createSelect, melt } from '@melt-ui/svelte';
  import { Check, ChevronDown } from 'lucide-svelte';

  type Option = { id: T; label: string };

  let {
    ariaLabel,
    value,
    options,
    pulse = false,
    menuStrategy,
    onSelect,
  }: {
    ariaLabel: string;
    value: T;
    options: Option[];
    pulse?: boolean;
    /** Fixed menus escape overflow clipping inside the diff. */
    menuStrategy?: 'absolute' | 'fixed';
    onSelect: (id: T) => void;
  } = $props();

  const {
    elements: { trigger, menu, option, label: selectLabel },
    states: { open, selected, selectedLabel },
    helpers: { isSelected },
  } = createSelect<T>({
    forceVisible: true,
    preventScroll: false,
    positioning: {
      placement: 'top-start',
      gutter: 6,
      sameWidth: false,
      ...(menuStrategy ? { strategy: menuStrategy } : {}),
    },
    onSelectedChange: ({ next }) => {
      const id = (next?.value ?? value) as T;
      const opt = options.find((o) => o.id === id) ?? options[0];
      if (opt && value !== opt.id) onSelect(opt.id);
      return next ?? (opt ? { value: opt.id, label: opt.label } : next);
    },
  });

  $effect(() => {
    const opt = options.find((o) => o.id === value) ?? options[0];
    if (!opt) return;
    const current = selected.get();
    if (current?.value === opt.id && current?.label === opt.label) return;
    selected.set({ value: opt.id, label: opt.label });
  });
</script>

<div class="pill">
  <span class="sr-only" use:melt={$selectLabel}>{ariaLabel}</span>
  <button type="button" class="pill-trigger" class:pulse use:melt={$trigger}>
    <span class="pill-value">{$selectedLabel || options[0]?.label || ''}</span>
    <span class="pill-chevron" aria-hidden="true"><ChevronDown size={14} /></span>
  </button>
  {#if $open}
    <div class="pill-menu" use:melt={$menu}>
      {#each options as opt (opt.id)}
        <div class="pill-option" use:melt={$option({ value: opt.id, label: opt.label })}>
          <span>{opt.label}</span>
          {#if $isSelected(opt.id)}
            <Check size={14} aria-hidden="true" />
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .pill {
    position: relative;
    min-width: 0;
    max-width: 8.5rem;
    flex: 0 1 auto;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .pill-trigger {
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
    font: inherit;
    font-size: 0.8rem;
  }

  .pill-trigger:focus,
  .pill-trigger[data-state='open'] {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-muted);
  }

  .pill-trigger.pulse {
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

  .pill-value {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pill-chevron {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .pill-menu {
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

  .pill-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.4rem 0.5rem;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.8rem;
    color: var(--fg);
  }

  .pill-option span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pill-option[data-highlighted],
  .pill-option[data-selected] {
    background: var(--accent-muted);
  }
</style>

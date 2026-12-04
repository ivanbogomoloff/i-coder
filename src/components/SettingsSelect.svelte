<script lang="ts" generics="T extends string">
  import { createSelect, melt } from '@melt-ui/svelte';
  import { Check, ChevronDown } from 'lucide-svelte';
  import { ignoreSelectTypeaheadWhenClosed } from '../lib/ui/select-keys';

  type Option = { id: T; label: string };

  let {
    label,
    value,
    options,
    hint,
    inline = false,
    onChange,
  }: {
    label: string;
    value: T;
    options: Option[];
    hint?: string;
    /**
     * Render the menu inside the parent instead of the body portal. Required inside `Dialog`:
     * the portal is appended to body under the dialog overlay, so the options can't be clicked.
     */
    inline?: boolean;
    onChange: (id: T) => void;
  } = $props();

  const {
    elements: {
      trigger,
      menu,
      option,
      label: selectLabel,
    },
    states: {
      open,
      selected,
      selectedLabel,
    },
    helpers: { isSelected },
  } = createSelect<T>({
    forceVisible: true,
    ...(inline ? { portal: null } : {}),
    positioning: { placement: 'bottom', sameWidth: true },
    onSelectedChange: ({ next }) => {
      const id = (next?.value ?? value) as T;
      const opt = options.find((o) => o.id === id) ?? options[0];
      if (opt && value !== opt.id) onChange(opt.id);
      return next ?? { value: opt.id, label: opt.label };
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

<div class="field">
  <span class="field-label" use:melt={$selectLabel}>{label}</span>
  <button
    type="button"
    class="select-trigger"
    use:melt={$trigger}
    onkeydowncapture={(e) => ignoreSelectTypeaheadWhenClosed(e, $open)}
  >
    <span class="select-value">{$selectedLabel || options[0]?.label || ''}</span>
    <span class="select-chevron" aria-hidden="true"><ChevronDown size={16} /></span>
  </button>
  {#if $open}
    <div class="select-menu" use:melt={$menu}>
      {#each options as opt (opt.id)}
        <div
          class="select-option"
          use:melt={$option({ value: opt.id, label: opt.label })}
        >
          <span>{opt.label}</span>
          {#if $isSelected(opt.id)}
            <Check size={14} aria-hidden="true" />
          {/if}
        </div>
      {/each}
    </div>
  {/if}
  {#if hint}
    <p class="hint">{hint}</p>
  {/if}
</div>

<style>
  .field-label {
    font-size: 0.8rem;
    color: var(--fg-muted);
  }

  .select-trigger {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    width: 100%;
    box-sizing: border-box;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 0.55rem 0.75rem;
    outline: none;
    text-align: left;
    cursor: pointer;
  }

  .select-trigger:focus,
  .select-trigger[data-state='open'] {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-muted);
  }

  .select-value {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .select-chevron {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .select-menu {
    z-index: 50;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    max-height: 240px;
    overflow: auto;
    padding: 0.25rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated, var(--bg));
    box-shadow: var(--shadow);
    outline: none;
  }

  .select-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.4rem 0.5rem;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.9rem;
  }

  .select-option[data-highlighted],
  .select-option[data-selected] {
    background: var(--accent-muted);
  }

  .hint {
    margin: 0.25rem 0 0;
    font-size: 0.75rem;
    color: var(--fg-muted);
    line-height: 1.4;
  }
</style>

<script lang="ts">
  import { createDialog, melt } from '@melt-ui/svelte';
  import { topLayer } from '../lib/ui/top-layer';

  let {
    open = false,
    title = '',
    wide = false,
    openFocus,
    onClose,
    children,
  }: {
    open?: boolean;
    title?: string;
    wide?: boolean;
    openFocus?: string | HTMLElement | null;
    onClose: () => void;
    children: import('svelte').Snippet;
  } = $props();

  const {
    elements: { overlay, content, title: titleEl, portalled },
    states: { open: openState },
  } = createDialog({
    forceVisible: true,
    openFocus,
    onOpenChange: ({ next }) => {
      if (!next) onClose();
      return next;
    },
  });

  $effect(() => {
    openState.set(open);
  });
</script>

{#if open}
  <div class="modal-root" popover="manual" use:melt={$portalled} use:topLayer>
    <div class="overlay" use:melt={$overlay}></div>
    <div class="dialog" class:dialog-wide={wide} use:melt={$content} role="dialog" aria-modal="true">
      {#if title}
        <h2 use:melt={$titleEl}>{title}</h2>
      {/if}
      {@render children()}
    </div>
  </div>
{/if}

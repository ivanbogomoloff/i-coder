<script lang="ts">
  import { createPopover, melt } from '@melt-ui/svelte';
  import { t } from '../lib/i18n';

  const {
    elements: { trigger, content, arrow },
    states: { open },
  } = createPopover({
    positioning: {
      placement: 'top',
    },
    forceVisible: true,
    // Dialog lives in the top layer. A body portal paints under it no matter the z-index.
    portal: '.modal-root',
  });
</script>

<button
  type="button"
  class="warn-btn"
  use:melt={$trigger}
  aria-label={$t('shell.custom.warnLabel')}
>
  ⚠️
</button>

{#if $open}
  <div class="popover" use:melt={$content}>
    <div class="arrow" use:melt={$arrow}></div>
    <p>
      <strong>{$t('shell.custom.warnTitle')}</strong>
      {$t('shell.custom.warnBody')}
    </p>
  </div>
{/if}

<style>
  .warn-btn {
    appearance: none;
    border: none;
    background: transparent;
    padding: 0;
    margin: 0;
    cursor: pointer;
    font-size: 0.95rem;
    line-height: 1;
    vertical-align: middle;
  }

  .popover {
    z-index: 1500;
    max-width: min(92vw, 360px);
    padding: 0.75rem 0.9rem;
    border-radius: 10px;
    border: 1px solid var(--border, #ddd);
    background: var(--bg-elevated, #fff);
    color: var(--fg, #111);
    box-shadow: var(--shadow, 0 8px 28px rgba(0, 0, 0, 0.18));
    font-size: 0.8rem;
    line-height: 1.45;
  }

  .popover p {
    margin: 0;
  }

  .arrow {
    position: absolute;
  }
</style>

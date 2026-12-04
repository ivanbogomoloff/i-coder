<script lang="ts">
  import { embeddingProgressStore } from '../lib/embedding/service';
  import { t } from '../lib/i18n';
  import EmbeddingProgressBar from './EmbeddingProgressBar.svelte';

  const RING_RADIUS = 7;
  const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
  /** How long a full ring stays on screen after the last file is indexed. */
  const FINISH_HOLD_MS = 800;

  let open = $state(false);
  let finishing = $state(false);
  let rootEl: HTMLSpanElement | undefined = $state();
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let wasBusy = false;

  const progress = $derived($embeddingProgressStore);
  const fraction = $derived(
    progress.total > 0 ? Math.min(1, Math.max(0, progress.indexed / progress.total)) : 0,
  );
  const shownFraction = $derived(finishing ? 1 : fraction);
  const visible = $derived(progress.remaining > 0 || finishing);
  const label = $derived(
    $t('lib.embedding.ring', { indexed: progress.indexed, total: progress.total }),
  );

  // Queue drained after real work (total > 0, not a stop/reset): fill the ring, hold, then hide.
  $effect(() => {
    const busyNow = progress.remaining > 0;
    const justFinished = wasBusy && !busyNow && progress.total > 0;
    wasBusy = busyNow;
    if (busyNow) {
      clearTimeout(hideTimer);
      finishing = false;
      return;
    }
    if (justFinished) {
      finishing = true;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        finishing = false;
        open = false;
      }, FINISH_HOLD_MS);
    }
  });

  $effect(() => () => clearTimeout(hideTimer));

  function onWindowPointerDown(event: PointerEvent) {
    if (open && rootEl && !rootEl.contains(event.target as Node)) open = false;
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (open && event.key === 'Escape') open = false;
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} />

{#if visible}
  <span class="embedding-index" bind:this={rootEl}>
    <button
      type="button"
      class="embedding-ring"
      class:done={finishing}
      title={label}
      aria-label={label}
      aria-expanded={open}
      aria-controls="embedding-progress-tip"
      onclick={() => (open = !open)}
    >
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
        <circle class="ring-track" cx="10" cy="10" r={RING_RADIUS} />
        <circle
          class="ring-fill"
          cx="10"
          cy="10"
          r={RING_RADIUS}
          stroke-dasharray="{shownFraction * RING_LENGTH} {RING_LENGTH}"
          transform="rotate(-90 10 10)"
        />
      </svg>
    </button>
    {#if open}
      <span id="embedding-progress-tip" class="embedding-popover" role="dialog" aria-label={$t('lib.embedding.indexTitle')}>
        <EmbeddingProgressBar />
      </span>
    {/if}
  </span>
{/if}

<style>
  .embedding-index {
    position: relative;
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
  }

  .embedding-ring {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    background: transparent;
    cursor: pointer;
    border-radius: 999px;
    line-height: 0;
  }

  .embedding-ring:focus-visible {
    outline: 1px solid var(--border);
    outline-offset: 2px;
  }

  .ring-track,
  .ring-fill {
    fill: none;
    stroke-width: 2.25;
    stroke-linecap: round;
  }

  .ring-track {
    stroke: color-mix(in srgb, var(--fg-muted) 32%, transparent);
  }

  .ring-fill {
    stroke: var(--accent);
    transition: stroke-dasharray 0.3s ease;
  }

  .embedding-popover {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    z-index: 50;
    box-sizing: border-box;
    width: max-content;
    max-width: min(24rem, calc(100vw - 1.5rem));
    padding: 0.7rem 0.8rem;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    box-shadow: var(--shadow);
  }

  @media (prefers-reduced-motion: reduce) {
    .ring-fill {
      transition: none;
    }
  }
</style>

<script lang="ts">
  import { untrack } from 'svelte';
  import { compareSnapshot, compareStats, type CompareSnapshot, type CompareStat } from '../lib/git/compare';
  import { t } from '../lib/i18n';

  let {
    snapshot = undefined,
    stats = undefined,
  }: {
    snapshot?: CompareSnapshot | null;
    stats?: Record<string, CompareStat>;
  } = $props();

  const RING_RADIUS = 7;
  const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
  /** Короткий подсчёт не вспыхивает, как индикатор индексации поиска. */
  const SHOW_DELAY_MS = 300;

  let shown = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const progress = $derived.by(() => {
    const source = snapshot === undefined ? $compareSnapshot : snapshot;
    const map = stats === undefined ? $compareStats : stats;
    const files = (source?.files ?? []).filter((file) => file.pending);
    const done = files.filter((file) => map[file.path]).length;
    return { total: files.length, done, left: files.length - done };
  });
  const active = $derived(progress.left > 0);
  const label = $derived(
    $t('modules.git.countProgress', { done: progress.done, total: progress.total }),
  );

  $effect(() => {
    const on = active;
    untrack(() => {
      if (on) {
        if (!shown && timer === undefined) {
          timer = setTimeout(() => {
            timer = undefined;
            shown = true;
          }, SHOW_DELAY_MS);
        }
        return;
      }
      clearTimeout(timer);
      timer = undefined;
      shown = false;
    });
  });

  $effect(() => () => {
    clearTimeout(timer);
  });
</script>

{#if shown && active}
  <span class="count-ring" role="status" title={label} aria-label={label}>
    <svg class="ring-svg" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <circle class="ring-track" cx="10" cy="10" r={RING_RADIUS} />
      <circle
        class="ring-fill"
        cx="10"
        cy="10"
        r={RING_RADIUS}
        stroke-dasharray="{RING_LENGTH * 0.28} {RING_LENGTH}"
        transform="rotate(-90 10 10)"
      />
    </svg>
  </span>
{/if}

<style>
  .count-ring {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    line-height: 0;
  }

  .ring-svg {
    animation: ring-spin 1.1s linear infinite;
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
  }

  @keyframes ring-spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>

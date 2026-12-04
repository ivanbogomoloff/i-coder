<script lang="ts">
  import { Pause, Play } from 'lucide-svelte';
  import { untrack } from 'svelte';
  import { t } from '../lib/i18n';
  import { searchIndexStatus, toggleSearchIndexing } from '../lib/search/index-control';

  const RING_RADIUS = 7;
  const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
  /** Runs shorter than this never show the indicator (avoids flicker on small projects). */
  const SHOW_DELAY_MS = 300;
  /** How long a full ring stays on screen after the walk finishes. */
  const FINISH_HOLD_MS = 800;

  let open = $state(false);
  let shown = $state(false);
  let finishing = $state(false);
  let rootEl: HTMLSpanElement | undefined = $state();
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const status = $derived($searchIndexStatus);
  const phase = $derived(status.phase);
  const paused = $derived(phase === 'paused');
  const running = $derived(phase === 'running');
  const active = $derived(running || paused);
  const visible = $derived(finishing || (active && shown));
  function indexedFiles(n: number): string {
    return $t(n === 1 ? 'editor.search.index.fileCount' : 'editor.search.index.filesCount', { n });
  }

  const label = $derived(
    paused
      ? $t('editor.search.index.pausedLabel', { files: indexedFiles(status.indexed) })
      : $t('editor.search.index.runningLabel', { files: indexedFiles(status.indexed) }),
  );
  const arcDash = $derived(
    finishing || paused ? `${RING_LENGTH} ${RING_LENGTH}` : `${RING_LENGTH * 0.28} ${RING_LENGTH}`,
  );

  // Phase changes only. Reads of local state are untracked so the effect does not re-run on them.
  $effect(() => {
    const next = phase;
    untrack(() => {
      if (next === 'running' || next === 'paused') {
        clearTimeout(hideTimer);
        finishing = false;
        if (!shown && showTimer === undefined) {
          showTimer = setTimeout(() => {
            showTimer = undefined;
            shown = true;
          }, SHOW_DELAY_MS);
        }
        return;
      }
      clearTimeout(showTimer);
      showTimer = undefined;
      if (next === 'done' && shown) {
        finishing = true;
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
          finishing = false;
          shown = false;
          open = false;
        }, FINISH_HOLD_MS);
        return;
      }
      // Idle, or a short run that ended before the delay: hide everything.
      clearTimeout(hideTimer);
      finishing = false;
      shown = false;
      open = false;
    });
  });

  $effect(() => () => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
  });

  function onWindowPointerDown(event: PointerEvent) {
    if (open && rootEl && !rootEl.contains(event.target as Node)) open = false;
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (open && event.key === 'Escape') open = false;
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} />

{#if visible}
  <span class="search-index" bind:this={rootEl}>
    <button
      type="button"
      class="search-index-ring"
      class:paused
      class:done={finishing}
      title={label}
      aria-label={label}
      aria-expanded={open}
      aria-controls="search-index-tip"
      onclick={() => (open = !open)}
    >
      <svg
        class="ring-svg"
        class:spinning={running}
        viewBox="0 0 20 20"
        width="16"
        height="16"
        aria-hidden="true"
      >
        <circle class="ring-track" cx="10" cy="10" r={RING_RADIUS} />
        <circle
          class="ring-fill"
          cx="10"
          cy="10"
          r={RING_RADIUS}
          stroke-dasharray={arcDash}
          transform="rotate(-90 10 10)"
        />
      </svg>
    </button>
    {#if open}
      <span id="search-index-tip" class="search-index-popover" role="dialog" aria-label={$t('editor.search.index.dialog')}>
        <span class="labels">
          <span>{paused ? $t('editor.search.index.paused') : $t('editor.search.index.dialog')}</span>
          {#if status.indexed > 0}
            <span class="count">{indexedFiles(status.indexed)}</span>
          {/if}
        </span>
        {#if status.current !== null}
          <span class="hint path" title={status.current || '/'}>{status.current || '/'}</span>
        {/if}
        <button
          type="button"
          class="pause-btn"
          aria-label={paused ? $t('editor.search.index.resume') : $t('editor.search.index.pause')}
          title={paused ? $t('editor.search.index.resume') : $t('editor.search.index.pause')}
          onclick={() => toggleSearchIndexing()}
        >
          {#if paused}
            <Play size={14} aria-hidden="true" />
            <span>{$t('editor.search.index.resumeShort')}</span>
          {:else}
            <Pause size={14} aria-hidden="true" />
            <span>{$t('editor.search.index.pauseShort')}</span>
          {/if}
        </button>
      </span>
    {/if}
  </span>
{/if}

<style>
  .search-index {
    position: relative;
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
  }

  .search-index-ring {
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

  .search-index-ring:focus-visible {
    outline: 1px solid var(--border);
    outline-offset: 2px;
  }

  .ring-svg.spinning {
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

  .search-index-ring.paused .ring-fill {
    stroke: color-mix(in srgb, var(--fg-muted) 70%, transparent);
  }

  .search-index-ring.done .ring-fill {
    stroke: var(--accent);
  }

  .search-index-popover {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    z-index: 50;
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    box-sizing: border-box;
    width: max-content;
    max-width: min(24rem, calc(100vw - 1.5rem));
    padding: 0.7rem 0.8rem;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    box-shadow: var(--shadow);
  }

  .labels {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.75rem;
    font-size: 0.8rem;
    color: var(--fg);
  }

  .labels > span {
    white-space: nowrap;
  }

  .count {
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }

  .hint {
    font-size: 0.75rem;
    color: var(--fg-muted);
  }

  .path {
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pause-btn {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.25rem 0.55rem;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    font-size: 0.8rem;
    cursor: pointer;
  }

  .pause-btn:hover {
    background: color-mix(in srgb, var(--fg-muted) 12%, transparent);
  }

  @keyframes ring-spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .ring-svg.spinning {
      animation: none;
    }
  }
</style>

<script lang="ts">
  import { embeddingBlockedReasonStore, embeddingProgressStore } from '../lib/embedding/service';
  import { t } from '../lib/i18n';

  let { off = false }: { off?: boolean } = $props();

  const percent = $derived(
    $embeddingProgressStore.total > 0
      ? Math.round(($embeddingProgressStore.indexed / $embeddingProgressStore.total) * 100)
      : 0,
  );
</script>

<div class="embedding-progress">
  {#if !off && $embeddingBlockedReasonStore}
    <p class="err" role="alert">{$embeddingBlockedReasonStore}</p>
  {/if}
  {#if off}
    <span class="hint">{$t('lib.embedding.off')}</span>
  {:else if $embeddingProgressStore.total === 0}
    <span class="hint">{$t('lib.embedding.noFiles')}</span>
  {:else}
    <div class="labels">
      <span>{$t('lib.embedding.indexedOf', { indexed: $embeddingProgressStore.indexed, total: $embeddingProgressStore.total })}</span>
      <span class="hint">{$t('lib.embedding.remaining', { count: $embeddingProgressStore.remaining })}</span>
    </div>
    <div
      class="bar"
      role="progressbar"
      aria-label={$t('lib.embedding.progressLabel')}
      aria-valuemin="0"
      aria-valuemax={$embeddingProgressStore.total}
      aria-valuenow={$embeddingProgressStore.indexed}
    >
      <div class="fill" style:width="{percent}%"></div>
    </div>
  {/if}
</div>

<style>
  .embedding-progress {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    min-width: 0;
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

  .hint {
    font-size: 0.75rem;
    color: var(--fg-muted);
  }

  .err {
    margin: 0;
    font-size: 0.8rem;
    line-height: 1.4;
    color: var(--danger, #c44);
  }

  .bar {
    height: 6px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--fg-muted) 22%, transparent);
    overflow: hidden;
  }

  .fill {
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
    transition: width 0.3s ease;
  }

  @media (prefers-reduced-motion: reduce) {
    .fill {
      transition: none;
    }
  }
</style>

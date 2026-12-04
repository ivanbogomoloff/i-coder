<script lang="ts">
  import { t } from '../lib/i18n';

  let { compact = false }: { compact?: boolean } = $props();
</script>

<div class="load" class:compact>
  {#if !compact}
    <p>{$t('shell.loading')}</p>
  {/if}
  <div class="progress" role="progressbar" aria-label={$t('shell.loading.label')}>
    <div class="progress-bar"></div>
  </div>
</div>

<style>
  .load {
    margin: 0;
  }

  p {
    margin: 0;
    padding: 1rem 1.1rem 0.65rem;
    color: var(--fg-muted);
    font-size: 0.9rem;
  }

  .progress {
    height: 2px;
    background: var(--border);
    overflow: hidden;
  }

  .progress-bar {
    height: 100%;
    width: 40%;
    background: var(--accent);
    animation: progress-slide 1.1s ease-in-out infinite;
  }

  @keyframes progress-slide {
    0% {
      transform: translateX(-100%);
    }
    100% {
      transform: translateX(350%);
    }
  }
</style>

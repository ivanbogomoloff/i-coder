<script lang="ts">
  import { t } from '../lib/i18n';

  let {
    animate = false,
    class: className = '',
  }: {
    animate?: boolean;
    class?: string;
  } = $props();

  const providers = $derived([
    { id: 'openai', label: $t('shell.promo.openai') },
    { id: 'codex', label: 'ChatGPT' },
    { id: 'ollama', label: 'Ollama' },
    { id: 'llamacpp', label: 'llama.cpp' },
    { id: 'anthropic', label: 'Anthropic' },
    { id: 'gemini', label: 'Gemini' },
  ]);
</script>

<div class="promo {className}" class:animate>
  <p class="promo-text">{$t('shell.promo.lead')}</p>
  <ul class="promo-names">
    {#each providers as p, i (p.id)}
      {#if i > 0}<li class="promo-sep" aria-hidden="true">·</li>{/if}
      <li class="promo-item">{p.label}</li>
    {/each}
  </ul>
  <p class="promo-more">{$t('shell.promo.more')}</p>
</div>

<style>
  .promo {
    position: relative;
    z-index: 1;
    width: min(52rem, 100%);
    padding: 1.25rem 1.5rem 1.4rem;
    border-radius: 1rem;
    border: 1px solid color-mix(in oklab, #c084fc 28%, transparent);
    background:
      linear-gradient(135deg, rgba(168, 85, 247, 0.14), rgba(88, 28, 135, 0.08) 45%, transparent),
      color-mix(in oklab, var(--bg-elevated) 82%, transparent);
  }

  .promo.animate {
    animation: rise 0.9s ease 0.15s both;
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(0.75rem);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  .promo-text {
    margin: 0 0 0.85rem;
    text-align: center;
    font-size: 0.92rem;
    color: color-mix(in oklab, var(--fg) 88%, transparent);
    letter-spacing: 0.01em;
  }

  .promo-names {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 0.35rem 0.55rem;
  }

  .promo-item {
    font-size: 0.88rem;
    font-weight: 500;
    letter-spacing: 0.01em;
    color: color-mix(in oklab, var(--fg) 92%, transparent);
    white-space: nowrap;
  }

  .promo-sep {
    color: color-mix(in oklab, var(--fg-muted) 55%, transparent);
    user-select: none;
  }

  .promo-more {
    margin: 0.65rem 0 0;
    text-align: center;
    font-size: 0.8rem;
    color: var(--fg-muted);
  }
</style>

<script lang="ts">
  import { Minus, Plus, X } from 'lucide-svelte';
  import { t } from '../lib/i18n';

  let {
    root,
  }: {
    root: HTMLElement | undefined;
  } = $props();

  const ZOOM_MIN = 0.5;
  const ZOOM_MAX = 3;
  const ZOOM_STEP = 0.25;

  let zoomOpen = $state(false);
  let zoomScale = $state(1);
  let zoomHost: HTMLDivElement | undefined = $state();
  let zoomSvgHtml = $state('');

  const zoomLabel = $derived(`${Math.round(zoomScale * 100)}%`);

  $effect(() => {
    const el = root;
    if (!el) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const zoomBtn = target.closest<HTMLButtonElement>('[data-md-mermaid-zoom]');
      if (!zoomBtn || !el.contains(zoomBtn)) return;
      event.preventDefault();
      openMermaidZoom(zoomBtn);
    };
    el.addEventListener('click', onClick);
    return () => el.removeEventListener('click', onClick);
  });

  $effect(() => {
    if (!zoomOpen || !zoomHost || !zoomSvgHtml) return;
    zoomHost.replaceChildren();
    const wrap = document.createElement('div');
    wrap.className = 'md-mermaid-zoom-scale';
    wrap.style.transform = `scale(${zoomScale})`;
    wrap.innerHTML = zoomSvgHtml;
    zoomHost.appendChild(wrap);
  });

  $effect(() => {
    if (!zoomOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeMermaidZoom();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  function openMermaidZoom(btn: HTMLButtonElement) {
    const block = btn.closest('.md-mermaid');
    const pre = block?.querySelector('pre.mermaid');
    const svg = pre?.querySelector('svg');
    if (!svg) return;
    zoomSvgHtml = svg.outerHTML;
    zoomScale = 1;
    zoomOpen = true;
  }

  function closeMermaidZoom() {
    zoomOpen = false;
    zoomSvgHtml = '';
    zoomScale = 1;
  }

  function nudgeZoom(delta: number) {
    const next = Math.round((zoomScale + delta) / ZOOM_STEP) * ZOOM_STEP;
    zoomScale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
  }

  function resetZoom() {
    zoomScale = 1;
  }
</script>

{#if zoomOpen}
  <div
    class="md-mermaid-modal"
    role="dialog"
    aria-modal="true"
    aria-label={$t('editor.mermaid.view')}
    tabindex="-1"
  >
    <button class="md-mermaid-modal-backdrop" type="button" aria-label={$t('editor.close')} onclick={closeMermaidZoom}
    ></button>
    <div class="md-mermaid-modal-panel">
      <div class="md-mermaid-modal-toolbar">
        <button
          class="md-mermaid-modal-btn"
          type="button"
          aria-label={$t('editor.zoomOut')}
          title={$t('editor.zoomOut')}
          disabled={zoomScale <= ZOOM_MIN}
          onclick={() => nudgeZoom(-ZOOM_STEP)}
        >
          <Minus size={14} />
        </button>
        <button
          class="md-mermaid-zoom-label"
          type="button"
          title={$t('editor.zoomReset')}
          aria-label={$t('editor.zoomReset')}
          onclick={resetZoom}
        >
          {zoomLabel}
        </button>
        <button
          class="md-mermaid-modal-btn"
          type="button"
          aria-label={$t('editor.zoomIn')}
          title={$t('editor.zoomIn')}
          disabled={zoomScale >= ZOOM_MAX}
          onclick={() => nudgeZoom(ZOOM_STEP)}
        >
          <Plus size={14} />
        </button>
        <button
          class="md-mermaid-modal-btn"
          type="button"
          aria-label={$t('editor.close')}
          title={$t('editor.close')}
          onclick={closeMermaidZoom}
        >
          <X size={14} />
        </button>
      </div>
      <div class="md-mermaid-modal-body" bind:this={zoomHost}></div>
    </div>
  </div>
{/if}

<style>
  :global(.md-mermaid) {
    position: relative;
  }

  :global(.md-mermaid-zoom) {
    position: absolute;
    top: 0.45rem;
    right: 0.45rem;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.7rem;
    height: 1.7rem;
    padding: 0;
    border: 1px solid var(--preview-border, var(--border));
    border-radius: 6px;
    background: var(--preview-bg, var(--bg));
    color: var(--preview-fg, var(--fg));
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.12s ease;
  }

  :global(.md-mermaid:hover .md-mermaid-zoom),
  :global(.md-mermaid:focus-within .md-mermaid-zoom) {
    opacity: 1;
    pointer-events: auto;
  }

  @media (hover: none) {
    :global(.md-mermaid-zoom) {
      opacity: 1;
      pointer-events: auto;
    }
  }

  :global(.md-mermaid-zoom:hover) {
    background: var(--preview-code-bg, var(--bg-elevated, color-mix(in srgb, var(--fg) 8%, var(--bg))));
  }

  .md-mermaid-modal {
    --mz-fg: var(--preview-fg, var(--fg));
    --mz-muted: var(--preview-muted, var(--fg-muted, var(--fg)));
    --mz-bg: var(--preview-bg, var(--bg));
    --mz-border: var(--preview-border, var(--border));
    --mz-panel: var(--preview-pre-bg, var(--bg-elevated, var(--bg)));
    --mz-hover: var(--preview-code-bg, var(--bg-elevated, color-mix(in srgb, var(--fg) 8%, var(--bg))));

    position: absolute;
    inset: 0;
    z-index: 5;
    display: flex;
    flex-direction: column;
  }

  .md-mermaid-modal-backdrop {
    position: absolute;
    inset: 0;
    border: 0;
    padding: 0;
    background: color-mix(in srgb, var(--mz-fg) 35%, transparent);
    cursor: pointer;
  }

  .md-mermaid-modal-panel {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    height: 100%;
    margin: 0.75rem;
    border: 1px solid var(--mz-border);
    border-radius: 10px;
    background: var(--mz-bg);
    overflow: hidden;
  }

  .md-mermaid-modal-toolbar {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.45rem 0.65rem;
    border-bottom: 1px solid var(--mz-border);
    background: var(--mz-panel);
  }

  .md-mermaid-modal-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.6rem;
    height: 1.6rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--mz-fg);
  }

  .md-mermaid-modal-btn:hover:not(:disabled) {
    background: var(--mz-hover);
  }

  .md-mermaid-modal-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .md-mermaid-zoom-label {
    min-width: 3.25rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--mz-muted);
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    padding: 0.2rem 0.35rem;
  }

  .md-mermaid-zoom-label:hover {
    background: var(--mz-hover);
    color: var(--mz-fg);
  }

  .md-mermaid-modal-body {
    flex: 1 1 auto;
    overflow: auto;
    padding: 1.25rem;
    display: flex;
    justify-content: center;
    align-items: flex-start;
  }

  .md-mermaid-modal-body :global(.md-mermaid-zoom-scale) {
    transform-origin: center top;
    transition: transform 0.12s ease;
  }

  .md-mermaid-modal-body :global(svg) {
    display: block;
    max-width: none;
    height: auto;
  }
</style>

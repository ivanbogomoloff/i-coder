<script lang="ts" module>
  import type { Component } from 'svelte';

  export type MenuIcon = Component<{ size?: number }>;

  export type MenuLeaf = {
    kind?: 'item';
    id: string;
    label: string;
    disabled?: boolean;
    danger?: boolean;
    hint?: string;
    icon?: MenuIcon;
    onclick: () => void;
  };

export type MenuItem =
  | MenuLeaf
  | { kind: 'sep'; id: string }
  | { kind: 'info'; id: string; label: string }
  | { kind: 'submenu'; id: string; label: string; disabled?: boolean; icon?: MenuIcon; items: MenuLeaf[] };
</script>

<script lang="ts">
  import { ChevronRight } from 'lucide-svelte';
  import { portal } from '../lib/ui/portal';
  import { topLayer } from '../lib/ui/top-layer';
  let {
    open,
    x,
    y,
    items,
    onClose,
    anchor = null,
  }: {
    open: boolean;
    x: number;
    y: number;
    items: MenuItem[];
    onClose: () => void;
    /** Повторный клик по этой кнопке не считается кликом снаружи. */
    anchor?: HTMLElement | null;
  } = $props();

  let menuEl = $state<HTMLDivElement | null>(null);
  let posX = $state(0);
  let posY = $state(0);
  let openSub = $state<string | null>(null);
  let subTop = $state(0);
  let stacked = $state(false);

  const subFlip = $derived(posX > (typeof window === 'undefined' ? 800 : window.innerWidth * 0.62));

  $effect(() => {
    const media = window.matchMedia('(max-width: 960px)');
    const apply = () => {
      stacked = media.matches;
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  });

  $effect(() => {
    if (!open) {
      openSub = null;
      return;
    }
    posX = x;
    posY = y;
    openSub = null;
  });

  $effect(() => {
    if (!open) return;

    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && menuEl?.contains(target)) return;
      if (target && anchor?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onScroll = () => onClose();

    const t = window.setTimeout(() => {
      window.addEventListener('pointerdown', onPointer, true);
      window.addEventListener('keydown', onKey);
      window.addEventListener('scroll', onScroll, true);
    }, 0);

    return () => {
      window.clearTimeout(t);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  });

  function clampToViewport(el: HTMLElement) {
    const pad = 8;
    const rect = el.getBoundingClientRect();
    // Закрытый popover — display:none, размер появится после showPopover.
    if (rect.width === 0 && rect.height === 0) return false;
    let nx = posX;
    let ny = posY;
    if (nx + rect.width > window.innerWidth - pad) nx = Math.max(pad, window.innerWidth - rect.width - pad);
    if (ny + rect.height > window.innerHeight - pad) ny = Math.max(pad, window.innerHeight - rect.height - pad);
    if (nx !== posX) posX = nx;
    if (ny !== posY) posY = ny;
    return true;
  }

  $effect(() => {
    if (!open || !menuEl) return;
    // Высота растёт, когда подменю раскрывается в потоке.
    void openSub;
    void stacked;
    const el = menuEl;
    const clamp = () => clampToViewport(el);
    if (clamp() && !(stacked && openSub)) return;
    const frame = requestAnimationFrame(clamp);
    return () => cancelAnimationFrame(frame);
  });

  $effect(() => {
    if (!open || !openSub || !menuEl) {
      subTop = 0;
      return;
    }
    // Зависимость от сдвига самого меню: подменю меряем уже у финальной позиции.
    void posX;
    void posY;
    const sub = menuEl.querySelector('.ctx-sub');
    const wrap = sub?.parentElement;
    if (!sub || !wrap) return;
    const pad = 8;
    const wrapTop = wrap.getBoundingClientRect().top;
    const height = sub.getBoundingClientRect().height;
    let top = 0;
    if (wrapTop + height > window.innerHeight - pad) {
      top = window.innerHeight - pad - height - wrapTop;
    }
    if (wrapTop + top < pad) top = pad - wrapTop;
    subTop = top;
  });
</script>

{#if open}
  <div
    class="ctx ctx-root"
    class:stacked
    popover="manual"
    use:portal
    use:topLayer
    bind:this={menuEl}
    style:left="{posX}px"
    style:top="{posY}px"
    role="menu"
    ontoggle={(e) => {
      if (e.newState === 'closed') onClose();
    }}
  >
    {#each items as item (item.id)}
      {#if item.kind === 'sep'}
        <div class="ctx-sep" role="separator"></div>
      {:else if item.kind === 'info'}
        <div class="ctx-info" role="presentation">{item.label}</div>
      {:else if item.kind === 'submenu'}
        <div
          class="ctx-subwrap"
          role="group"
          onmouseenter={() => {
            if (stacked || item.disabled) return;
            openSub = item.id;
          }}
          onmouseleave={() => {
            if (stacked) return;
            if (openSub === item.id) openSub = null;
          }}
        >
          <button
            class="ctx-item"
            type="button"
            role="menuitem"
            data-menu-id={item.id}
            disabled={item.disabled}
            aria-haspopup="menu"
            aria-expanded={openSub === item.id}
            onclick={() => {
              if (!stacked || item.disabled) return;
              openSub = openSub === item.id ? null : item.id;
            }}
          >
            <span class="ctx-main">
              {#if item.icon}
                {@const Icon = item.icon}
                <span class="ctx-ico" aria-hidden="true"><Icon size={14} /></span>
              {/if}
              <span>{item.label}</span>
            </span>
            <span class="ctx-chevron" class:open={stacked && openSub === item.id}>
              <ChevronRight size={14} />
            </span>
          </button>
          {#if openSub === item.id}
            <div class="ctx ctx-sub" class:flip={subFlip && !stacked} class:stacked style:top={stacked ? 'auto' : `${subTop}px`} role="menu">
              {#each item.items as sub (sub.id)}
                <button
                  class="ctx-item"
                  class:danger={sub.danger}
                  type="button"
                  role="menuitem"
                  data-menu-id={sub.id}
                  disabled={sub.disabled}
                  onclick={() => {
                    if (sub.disabled) return;
                    sub.onclick();
                    onClose();
                  }}
                >
                  <span class="ctx-main">
                    {#if sub.icon}
                      {@const Icon = sub.icon}
                      <span class="ctx-ico" aria-hidden="true"><Icon size={14} /></span>
                    {/if}
                    <span>{sub.label}</span>
                  </span>
                  {#if sub.hint}<span class="ctx-hint">{sub.hint}</span>{/if}
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <button
          class="ctx-item"
          class:danger={item.danger}
          type="button"
          role="menuitem"
          data-menu-id={item.id}
          disabled={item.disabled}
          onclick={() => {
            if (item.disabled) return;
            item.onclick();
            onClose();
          }}
        >
          <span class="ctx-main">
            {#if item.icon}
              {@const Icon = item.icon}
              <span class="ctx-ico" aria-hidden="true"><Icon size={14} /></span>
            {/if}
            <span>{item.label}</span>
          </span>
          {#if item.hint}<span class="ctx-hint">{item.hint}</span>{/if}
        </button>
      {/if}
    {/each}
  </div>
{/if}

<style>
  /* UA [popover] центрирует блок (inset:0; margin:auto) и ставит overflow:auto. */
  .ctx-root {
    margin: 0;
    inset: auto;
    width: max-content;
    height: auto;
    overflow: visible;
    color: inherit;
  }

  .ctx {
    position: fixed;
    z-index: 2000;
    min-width: 180px;
    padding: 0.35rem;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: 10px;
    box-shadow: var(--shadow);
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .ctx-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    width: 100%;
    border: 0;
    background: transparent;
    color: var(--fg);
    text-align: left;
    padding: 0.4rem 0.55rem;
    border-radius: 6px;
    font-size: 0.85rem;
  }

  .ctx-main {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    min-width: 0;
  }

  .ctx-ico {
    display: flex;
    flex: none;
    color: var(--fg-muted);
  }

  .ctx-hint {
    color: var(--fg-muted);
    font-size: 0.75rem;
  }

  .ctx-item:hover:not(:disabled) {
    background: var(--bg-hover);
  }

  .ctx-item:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .ctx-item.danger {
    color: var(--danger);
  }

  .ctx-sep {
    height: 1px;
    margin: 0.25rem 0.35rem;
    background: var(--border);
  }

  .ctx-info {
    padding: 0.28rem 0.55rem;
    color: var(--fg-muted);
    font-size: 0.75rem;
    user-select: none;
  }

  .ctx-subwrap {
    position: relative;
  }

  .ctx-sub {
    position: absolute;
    left: calc(100% - 4px);
    top: 0;
    width: max-content;
    max-width: min(28rem, calc(100vw - 16px));
    max-height: calc(100vh - 16px);
    overflow-x: clip;
    overflow-y: auto;
  }

  .ctx-sub .ctx-item {
    width: auto;
    max-width: 100%;
    min-width: 0;
    white-space: nowrap;
  }

  .ctx-sub .ctx-main {
    overflow: hidden;
  }

  .ctx-sub .ctx-main > span:not(.ctx-ico) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ctx-sub .ctx-hint {
    flex-shrink: 0;
  }

  .ctx-sub.flip {
    left: auto;
    right: calc(100% - 4px);
  }

  .ctx-chevron {
    display: flex;
    flex: none;
  }

  .ctx-chevron.open {
    transform: rotate(90deg);
  }

  /* Узкий экран: подменю в потоке под пунктом, а не карточкой сбоку. */
  @media (max-width: 960px) {
    .ctx-root {
      max-width: calc(100vw - 16px);
      max-height: calc(100vh - 16px);
      overflow: auto;
    }

    .ctx-item {
      min-width: 0;
      white-space: normal;
    }

    .ctx-sub.stacked {
      position: static;
      left: auto;
      right: auto;
      top: auto;
      width: auto;
      min-width: 0;
      max-width: none;
      max-height: none;
      margin: 0;
      padding: 0.1rem 0 0.15rem 0.85rem;
      border: 0;
      border-radius: 0;
      background: transparent;
      box-shadow: none;
      overflow: visible;
    }

    .ctx-sub.stacked .ctx-item {
      width: 100%;
      white-space: normal;
    }

    .ctx-sub.stacked .ctx-main > span:not(.ctx-ico) {
      overflow: visible;
      text-overflow: unset;
      white-space: normal;
    }
  }
</style>

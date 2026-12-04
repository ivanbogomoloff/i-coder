<script lang="ts">
  import { tick } from 'svelte';
  import { Braces, ChevronDown, ChevronUp, Play } from 'lucide-svelte';
  import type { HttpRequestBlock } from '../lib/http-client';
  import { t } from '../lib/i18n';

  let {
    blocks,
    index,
    onPrev,
    onNext,
    onSelect,
    envNames,
    selectedEnv,
    onEnvChange,
    onOpenEnvs,
    fileVarEntries,
    varsOpen,
    onToggleVars,
    onResetVars,
    onCopyVarValue,
    showProxy = false,
    proxyOverride = '',
    proxyPlaceholder = 'http://host:port',
    onProxyInput,
    running = false,
    runningAll = false,
    onRun,
    onRunAll,
    onStop,
  }: {
    blocks: HttpRequestBlock[];
    index: number;
    onPrev: () => void;
    onNext: () => void;
    onSelect: (startLine: number) => void;
    envNames: string[];
    selectedEnv: string | null;
    onEnvChange: (name: string) => void;
    onOpenEnvs: () => void;
    fileVarEntries: [string, string][];
    varsOpen: boolean;
    onToggleVars: () => void;
    onResetVars: () => void;
    onCopyVarValue: (value: string) => void;
    showProxy?: boolean;
    proxyOverride?: string;
    proxyPlaceholder?: string;
    onProxyInput?: (value: string) => void;
    running?: boolean;
    runningAll?: boolean;
    onRun: () => void;
    onRunAll: () => void;
    onStop: () => void;
  } = $props();

  const showNav = $derived(blocks.length > 1);

  let navEl = $state<HTMLDivElement | null>(null);
  let varsBtn = $state<HTMLButtonElement | null>(null);
  let varsPop = $state<HTMLDivElement | null>(null);

  function placeVarsPop() {
    const pop = varsPop;
    const btn = varsBtn;
    if (!pop || !btn) return;
    const rect = btn.getBoundingClientRect();
    const width = pop.offsetWidth;
    const height = pop.offsetHeight;
    let top = rect.bottom + 4;
    let left = rect.left;
    if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - 8 - width);
    if (left < 8) left = 8;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 4);
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
  }

  function onVarsToggle(event: Event) {
    const toggle = event as ToggleEvent;
    if (toggle.newState !== 'open') return;
    placeVarsPop();
  }

  $effect(() => {
    const pop = varsPop;
    const open = varsOpen;
    fileVarEntries;
    if (!pop) return;
    if (open) {
      if (!pop.matches(':popover-open')) pop.showPopover();
      void tick().then(() => {
        if (varsOpen) placeVarsPop();
      });
    } else if (pop.matches(':popover-open')) {
      pop.hidePopover();
    }
  });

  $effect(() => {
    if (!varsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onToggleVars();
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (varsPop?.contains(target) || varsBtn?.contains(target)) return;
      onToggleVars();
    };
    const onReflow = () => placeVarsPop();
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer);
    window.addEventListener('resize', onReflow);
    navEl?.addEventListener('scroll', onReflow);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('resize', onReflow);
      navEl?.removeEventListener('scroll', onReflow);
    };
  });

  function label(block: HttpRequestBlock): string {
    const name = block.name?.trim();
    if (name) return name;
    return `${block.method} ${block.url}`;
  }

  $effect(() => {
    const el = navEl;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (e.deltaY === 0) return;
      e.preventDefault();
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && el.contains(focused)) focused.blur();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });
</script>

<div class="http-nav" bind:this={navEl} role="toolbar" aria-label={$t('modules.http.client')}>
  <div class="row">
    <label class="http-field">
      <span>{$t('modules.http.envLabel')}</span>
      <select
        value={selectedEnv ?? ''}
        onchange={(e) => onEnvChange((e.currentTarget as HTMLSelectElement).value)}
      >
        <option value="">—</option>
        {#each envNames as name}
          <option value={name}>{name}</option>
        {/each}
      </select>
    </label>
    <button
      type="button"
      class="http-icon"
      title={$t('modules.http.envs')}
      aria-label={$t('modules.http.envs')}
      onclick={onOpenEnvs}
    >
      <Braces size={14} />
    </button>
    <div class="vars">
      <button
        type="button"
        class="http-btn"
        bind:this={varsBtn}
        aria-expanded={varsOpen}
        aria-haspopup="dialog"
        onclick={onToggleVars}
      >
        {$t('modules.http.varsCount', { count: fileVarEntries.length })}
      </button>
      <div
        class="vars-pop"
        popover="manual"
        bind:this={varsPop}
        role="dialog"
        aria-label={$t('modules.http.fileVars')}
        ontoggle={onVarsToggle}
      >
        {#if !fileVarEntries.length}
          <div class="muted">{$t('modules.http.noFileVars')}</div>
        {:else}
          <ul>
            {#each fileVarEntries as [k, v] (k)}
              <li>
                <code>{k}</code>
                <span class="eq" aria-hidden="true">=</span>
                <button
                  type="button"
                  class="var-value"
                  title={$t('modules.http.copyValue')}
                  onclick={() => onCopyVarValue(v)}
                >{v}</button>
              </li>
            {/each}
          </ul>
        {/if}
        <button type="button" class="http-btn danger" onclick={onResetVars}>{$t('modules.http.reset')}</button>
      </div>
    </div>
    {#if showProxy}
      <label class="http-field proxy">
        <span>{$t('modules.http.proxyLabel')}</span>
        <input
          type="text"
          placeholder={proxyPlaceholder}
          value={proxyOverride}
          spellcheck="false"
          autocorrect="off"
          autocapitalize="off"
          autocomplete="off"
          writingsuggestions="false"
          oninput={(e) => onProxyInput?.((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
    {/if}
    <button type="button" class="http-btn primary" disabled={running || runningAll} onclick={onRun}>
      <Play size={12} />
      {running && !runningAll ? '…' : $t('modules.common.run')}
    </button>
    {#if runningAll}
      <button type="button" class="http-btn danger" onclick={onStop}>{$t('modules.http.stop')}</button>
    {:else}
      <button type="button" class="http-btn" disabled={running} onclick={onRunAll}>
        <Play size={12} />
        {$t('modules.http.all')}
      </button>
    {/if}
    {#if showNav}
      <span class="sep" aria-hidden="true"></span>
      <span class="pos">{$t('modules.common.position', { current: index + 1, total: blocks.length })}</span>
      <button
        class="http-icon"
        type="button"
        title={$t('modules.http.prevRequest')}
        aria-label={$t('modules.http.prevRequest')}
        onclick={onPrev}
      >
        <ChevronUp size={14} />
      </button>
      <button
        class="http-icon"
        type="button"
        title={$t('modules.http.nextRequest')}
        aria-label={$t('modules.http.nextRequest')}
        onclick={onNext}
      >
        <ChevronDown size={14} />
      </button>
      <select
        class="req-select"
        aria-label={$t('modules.http.request')}
        value={String(blocks[index]?.startLine ?? '')}
        onchange={(e) => onSelect(Number((e.currentTarget as HTMLSelectElement).value))}
      >
        {#each blocks as block, i (block.startLine)}
          <option value={String(block.startLine)}>{i + 1}. {label(block)}</option>
        {/each}
      </select>
    {/if}
  </div>
</div>

<style>
  .http-nav {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--fg);
    font-size: 0.75rem;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .http-nav::-webkit-scrollbar {
    display: none;
  }

  .row {
    display: flex;
    flex-direction: row;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0.3rem;
    width: max-content;
    min-width: 100%;
    white-space: nowrap;
  }

  .sep {
    flex: 0 0 auto;
    width: 1px;
    align-self: stretch;
    min-height: 1.2rem;
    margin: 0 0.15rem;
    background: var(--border);
  }

  .http-field {
    display: inline-flex;
    flex-direction: row;
    flex: 0 0 auto;
    align-items: center;
    gap: 0.25rem;
    margin: 0;
    font-size: 0.72rem;
    color: var(--fg-muted);
  }

  .http-field select,
  .http-field input {
    font: inherit;
    font-size: 0.75rem;
    color: var(--fg);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 0.12rem 0.3rem;
  }

  .http-field.proxy input {
    width: 8rem;
  }

  .http-btn {
    display: inline-flex;
    flex-direction: row;
    flex: 0 0 auto;
    align-items: center;
    gap: 0.25rem;
    margin: 0;
    font: inherit;
    font-size: 0.72rem;
    font-weight: 400;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    border-radius: 5px;
    padding: 0.12rem 0.35rem;
    cursor: pointer;
    white-space: nowrap;
  }

  .http-btn:hover {
    background: var(--bg-hover, var(--accent-muted, rgba(127, 127, 127, 0.15)));
  }

  .http-btn.primary {
    background: var(--accent-muted, rgba(127, 127, 127, 0.2));
    border-color: transparent;
  }

  .http-btn.danger {
    color: var(--danger, #c44);
  }

  .http-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .http-icon {
    display: grid;
    place-items: center;
    flex: 0 0 auto;
    width: 1.55rem;
    height: 1.55rem;
    margin: 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 5px;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
  }

  .http-icon:hover {
    background: var(--bg-hover);
  }

  .vars {
    position: relative;
    flex: 0 0 auto;
  }

  .vars-pop {
    position: fixed;
    inset: unset;
    width: max-content;
    max-width: min(28rem, calc(100vw - 16px));
    height: max-content;
    margin: 0;
    min-width: 14rem;
    padding: 0.5rem;
    overflow: visible;
    color: var(--fg);
    background: var(--bg-elevated, var(--bg));
    border: 1px solid var(--border);
    border-radius: 6px;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
    white-space: normal;
  }

  .vars-pop ul {
    list-style: none;
    margin: 0 0 0.4rem;
    padding: 0;
    max-height: 16rem;
    overflow: auto;
    font-size: 0.75rem;
  }

  .vars-pop li {
    display: flex;
    align-items: flex-start;
    gap: 0.35rem;
    margin: 0 0 0.35rem;
    font-family: var(--font-mono, ui-monospace, monospace);
  }

  .vars-pop li:last-child {
    margin-bottom: 0;
  }

  .vars-pop code {
    flex: 0 0 auto;
  }

  .eq {
    flex: 0 0 auto;
    color: var(--fg-muted);
  }

  .var-value {
    flex: 1 1 auto;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    cursor: pointer;
  }

  .var-value:hover {
    text-decoration: underline;
  }

  .muted {
    color: var(--fg-muted);
    font-size: 0.75rem;
    margin-bottom: 0.35rem;
  }

  .pos {
    flex: 0 0 auto;
    font-family: var(--font-mono, ui-monospace, monospace);
    color: var(--fg-muted);
  }

  .req-select {
    flex: 0 1 auto;
    max-width: 14rem;
    min-width: 0;
    padding: 0.12rem 1.4rem 0.12rem 0.3rem;
    border: 1px solid var(--border);
    border-radius: 5px;
    background-color: var(--bg);
    color: var(--fg);
    font: inherit;
    text-overflow: ellipsis;
  }
</style>

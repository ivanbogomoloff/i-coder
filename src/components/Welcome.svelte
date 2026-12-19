<script lang="ts">
  import { onMount } from 'svelte';
  import { FolderOpen, FolderPlus, Sparkles, Cloud, Download, X } from 'lucide-svelte';
  import { buildLabel } from '../lib/build-info';
  import { locale, t } from '../lib/i18n';
  import { isDesktop } from '../lib/platform/detect';
  import { MAX_RECENT_PROJECTS } from '../lib/fs/idb';
  import { isDefaultProjectName, type RecentProject } from '../lib/fs/store';
  import { authState, isAuthenticated } from '../lib/stores/auth';
  import { productChrome, productFeatures } from '../lib/product/features';
  import ProductLoginButton from './ProductLoginButton.svelte';
  import ProductOpenCloudItem from './ProductOpenCloudItem.svelte';
  import ProductSiteFooter from './ProductSiteFooter.svelte';
  import ProductSupportChannels from './ProductSupportChannels.svelte';
  import ProvidersPromo from './ProvidersPromo.svelte';
  import Dialog from './Dialog.svelte';
  import LoginPanel from './LoginPanel.svelte';

  let {
    recent = [],
    onCreate,
    onOpen,
    onOpenRecent,
    onForgetRecent,
    onOpenCloud,
  }: {
    recent?: RecentProject[];
    onCreate: () => void;
    onOpen: () => void;
    onOpenRecent: (project: RecentProject) => void;
    onForgetRecent: (project: RecentProject) => void;
    onOpenCloud: () => void;
  } = $props();

  let loginOpen = $state(false);
  let openMenu = $state(false);
  let openMenuEl = $state<HTMLDivElement | null>(null);

  const buildMeta = $derived.by(() => {
    void $locale;
    return buildLabel();
  });
  const desktop = isDesktop();

  function openLogin() {
    if (desktop) {
      void import('../lib/auth/desktop-login').then((m) => m.openDesktopLogin());
      return;
    }
    loginOpen = true;
  }

  function openExternalProfile() {
    void import('../lib/auth/desktop-login').then((m) => m.openDesktopProfile());
  }

  function onOpenClick() {
    if (!$isAuthenticated) {
      onOpen();
      return;
    }
    openMenu = !openMenu;
  }

  function chooseLocal() {
    openMenu = false;
    onOpen();
  }

  function chooseCloud() {
    openMenu = false;
    onOpenCloud();
  }

  onMount(() => {
    const onPointer = (e: PointerEvent) => {
      if (openMenu && openMenuEl && !openMenuEl.contains(e.target as Node)) openMenu = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openMenu) openMenu = false;
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey);
    };
  });

  const recentLimit = MAX_RECENT_PROJECTS;
  const cloudRecent = $derived(
    $productChrome && $isAuthenticated
      ? recent
          .filter((p): p is Extract<RecentProject, { kind: 'cloud' }> => p.kind === 'cloud')
          .slice(0, recentLimit)
      : [],
  );
  const localRecent = $derived(
    recent
      .filter((p): p is Extract<RecentProject, { kind: 'local' }> => p.kind === 'local')
      .slice(0, recentLimit),
  );
  const hasRecent = $derived(cloudRecent.length > 0 || localRecent.length > 0);
</script>

<section class="welcome" class:desktop>
  <div class="glow" aria-hidden="true"></div>
  <div class="welcome-body">
    <div class="content">
      <p class="eyebrow"><Sparkles size={16} /> {$t('shell.welcome.eyebrow')}</p>
      <h1>{$t('shell.brand')}</h1>
      {#if !desktop}
        <p class="lead">
          {$t('shell.welcome.leadFree')} <br>
          {$t('shell.welcome.leadModels')}
        </p>
      <div class="welcome-promo">
        <ProvidersPromo animate />
      </div>

      <div class="desktop-cta">
        {#if $productFeatures.download}
          <a class="btn btn-ghost" href="/download/">
            <Download size={18} />
            {$t('shell.action.download')}
          </a>
        {/if}
      </div>
      <br>
      <p class="lead">
        {$t('shell.welcome.leadBrowser1')}<br>
        {$t('shell.welcome.leadBrowser2')}
      </p>
    {/if}
      <div class="actions">
        <button class="btn" type="button" onclick={onCreate}>
          <FolderPlus size={18} />
          {$t('shell.welcome.create')}
        </button>
        <div class="open-menu-wrap" bind:this={openMenuEl}>
          <button
            class="btn btn-ghost"
            type="button"
            aria-haspopup={$isAuthenticated ? 'menu' : undefined}
            aria-expanded={$isAuthenticated ? openMenu : undefined}
            onclick={onOpenClick}
          >
            <FolderOpen size={18} />
            {$t('shell.welcome.open')}
          </button>
          {#if openMenu}
            <div class="open-menu" role="menu">
              <button class="open-menu-item" type="button" role="menuitem" onclick={chooseLocal}>
                <FolderOpen size={16} />
                {$t('shell.welcome.localProject')}
              </button>
              <ProductOpenCloudItem variant="welcome" onOpen={chooseCloud} />
            </div>
          {/if}
        </div>
        {#if $authState.status === 'anonymous'}
          <ProductLoginButton variant="welcome" onLogin={openLogin} />
        {:else if $productFeatures.profile && desktop}
          <button class="auth-link" type="button" onclick={() => void openExternalProfile()}>
            {$t('shell.action.profile')}
          </button>
        {:else if $productFeatures.profile}
          <a class="auth-link" href="/profile/">
            {$t('shell.action.profile')}
          </a>
        {/if}
      </div>

      {#if hasRecent}
        <div class="recent">
          {#if cloudRecent.length}
            <p class="recent-label"><Cloud size={14} /> {$t('shell.group.cloud')}</p>
            <ul class="recent-list">
              {#each cloudRecent as project (project.projectId)}
                <li class="recent-row">
                  <button
                    class="recent-item"
                    type="button"
                    onclick={() => onOpenRecent(project)}
                    title={$t('shell.welcome.cloudItem', { name: isDefaultProjectName(project.name) ? $t('shell.project.untitled') : project.name })}
                  >
                    <Cloud size={16} />
                    <span class="recent-name">{isDefaultProjectName(project.name) ? $t('shell.project.untitled') : project.name}</span>
                  </button>
                  <button
                    class="recent-forget"
                    type="button"
                    title={$t('shell.welcome.forgetRecent')}
                    aria-label={$t('shell.welcome.forgetRecent')}
                    onclick={() => onForgetRecent(project)}
                  >
                    <X size={14} />
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
          {#if localRecent.length}
            <p class="recent-label" class:spaced={cloudRecent.length > 0}>
              <FolderOpen size={14} /> {$t('shell.group.local')}
            </p>
            <ul class="recent-list">
              {#each localRecent as project (project.projectId)}
                <li class="recent-row">
                  <button
                    class="recent-item"
                    type="button"
                    onclick={() => onOpenRecent(project)}
                    title={isDefaultProjectName(project.name) ? $t('shell.project.untitled') : project.name}
                  >
                    <FolderOpen size={16} />
                    <span class="recent-name">{isDefaultProjectName(project.name) ? $t('shell.project.untitled') : project.name}</span>
                  </button>
                  <button
                    class="recent-forget"
                    type="button"
                    title={$t('shell.welcome.forgetRecent')}
                    aria-label={$t('shell.welcome.forgetRecent')}
                    onclick={() => onForgetRecent(project)}
                  >
                    <X size={14} />
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        </div>
      {/if}
    </div>
  </div>

  {#if !desktop && $productFeatures.siteChrome}
    <div class="welcome-footer">
      <ProductSiteFooter buildMeta={buildMeta} showDisclaimer showPaymentRefund={false} />
      <ProductSupportChannels compact />
    </div>
  {/if}
</section>

{#if !desktop}
  <Dialog open={loginOpen} title={$t('shell.login.title')} onClose={() => (loginOpen = false)}>
    <LoginPanel next="/" onSuccess={() => (loginOpen = false)} />
  </Dialog>
{/if}

<style>
  .welcome {
    position: relative;
    min-height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    overflow: hidden;
    padding: 2rem 1rem 0.85rem;
    background:
      radial-gradient(ellipse 80% 60% at 50% -10%, rgba(168, 85, 247, 0.35), transparent 60%),
      radial-gradient(ellipse 50% 40% at 80% 80%, rgba(88, 28, 135, 0.35), transparent 55%),
      var(--bg);
  }

  .welcome.desktop {
    height: 100%;
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding-bottom: 2rem;
  }

  .welcome-body {
    position: relative;
    z-index: 1;
    flex: 1 0 auto;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
  }

  .glow {
    position: absolute;
    width: 40rem;
    height: 40rem;
    border-radius: 50%;
    background: radial-gradient(circle, rgba(168, 85, 247, 0.28), transparent 70%);
    opacity: 0.85;
    pointer-events: none;
  }

  .content {
    position: relative;
    text-align: center;
    max-width: 36rem;
    padding: 1rem 2rem 2rem;
    animation: rise 0.7s ease both;
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(12px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    color: var(--accent-hover);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    font-size: 0.75rem;
    margin: 0 0 0.75rem;
  }

  h1 {
    font-size: clamp(3rem, 8vw, 4.5rem);
    margin: 0;
    letter-spacing: -0.04em;
    background: linear-gradient(120deg, #f5e9ff 20%, #c084fc 60%, #818cf8);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }

  .lead {
    color: var(--fg-muted);
    font-size: 1.05rem;
    line-height: 1.55;
    margin: 1rem 0 1.75rem;
  }

  .actions {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
  }

  .open-menu-wrap {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  .open-menu {
    position: absolute;
    top: calc(100% + 0.35rem);
    z-index: 5;
    min-width: 14.5rem;
    padding: 0.35rem;
    border-radius: 0.7rem;
    border: 1px solid color-mix(in oklab, var(--border) 80%, transparent);
    background: var(--bg-elevated);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .open-menu-item {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    width: 100%;
    padding: 0.55rem 0.7rem;
    border: none;
    border-radius: 0.5rem;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.9rem;
    cursor: pointer;
    text-align: left;
  }

  .open-menu-item:hover {
    background: color-mix(in oklab, var(--accent) 18%, transparent);
  }

  .auth-link {
    margin: 0;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: 0.85rem;
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 0.15em;
    text-decoration-color: color-mix(in oklab, var(--fg-muted) 45%, transparent);
  }

  .auth-link:hover {
    color: var(--fg);
    text-decoration-color: color-mix(in oklab, var(--fg) 40%, transparent);
  }

  .recent {
    margin-top: 1.75rem;
    text-align: left;
  }

  .recent-label {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    margin: 0 0 0.6rem;
    font-size: 0.75rem;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--fg-muted);
  }

  .recent-label.spaced {
    margin-top: 1rem;
  }

  .recent-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .recent-row {
    display: flex;
    align-items: stretch;
    gap: 0.35rem;
  }

  .recent-item {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    flex: 1;
    min-width: 0;
    padding: 0.65rem 0.85rem;
    border-radius: 0.65rem;
    border: 1px solid color-mix(in oklab, var(--border) 80%, transparent);
    background: color-mix(in oklab, var(--bg-elevated) 55%, transparent);
    color: var(--fg);
    cursor: pointer;
    text-align: left;
    font: inherit;
    transition:
      border-color 0.18s ease,
      background 0.18s ease,
      transform 0.18s ease;
  }

  .recent-item:hover {
    border-color: color-mix(in oklab, var(--accent) 55%, var(--border));
    background: color-mix(in oklab, var(--bg-elevated) 80%, transparent);
    transform: translateY(-1px);
  }

  .recent-forget {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 2.35rem;
    padding: 0;
    border-radius: 0.65rem;
    border: 1px solid color-mix(in oklab, var(--border) 80%, transparent);
    background: color-mix(in oklab, var(--bg-elevated) 55%, transparent);
    color: var(--fg-muted);
    cursor: pointer;
    transition:
      border-color 0.18s ease,
      background 0.18s ease,
      color 0.18s ease;
  }

  .recent-forget:hover {
    border-color: color-mix(in oklab, var(--accent) 55%, var(--border));
    background: color-mix(in oklab, var(--bg-elevated) 80%, transparent);
    color: var(--fg);
  }

  .recent-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.9rem;
  }

  .hint {
    margin-top: 1.5rem;
    font-size: 0.8rem;
    color: var(--fg-muted);
  }

  .welcome-promo {
    position: relative;
    z-index: 1;
    width: min(52rem, 100%);
    margin-top: 1.5rem;
  }

  .desktop-cta {
    position: relative;
    z-index: 1;
    width: min(36rem, 100%);
    margin-top: 1.75rem;
    text-align: center;
  }

  .desktop-cta p {
    margin: 0 0 1rem;
    color: var(--fg-muted);
    font-size: 0.95rem;
    line-height: 1.55;
  }

  .desktop-cta a.btn {
    text-decoration: none;
  }

  .welcome-footer {
    position: relative;
    z-index: 2;
    flex-shrink: 0;
    width: min(42rem, 100%);
    margin-top: 2rem;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
  }
</style>

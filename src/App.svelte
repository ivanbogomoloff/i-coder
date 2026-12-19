<script lang="ts">
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { X } from 'lucide-svelte';
  import Welcome from './components/Welcome.svelte';
  import IdeShell from './components/IdeShell.svelte';
  import Dialog from './components/Dialog.svelte';
  import {
    fsReady,
    openProject,
    tryRestoreProject,
    changeProject,
    closeProject,
    listRecentProjects,
    forgetRecentProject,
    openCloudProject,
    openRecentProject,
    reopenRecentLocalFolder,
    downloadRemoteArchiveToPc,
    openStartupProject,
    createMemoryProject,
    openingProjectMessage,
    syncProgress,
    workspaceBusy,
    cancelProjectOpen,
    type RecentProject,
  } from './lib/fs/store';
  import { isDesktop } from './lib/platform/detect';
  import { prepareInitialContent } from './lib/editor/auto-format';
  import { ui, workspaceName } from './lib/stores/app';
  import { applyAppearance } from './lib/appearance';
  import { authState, refreshAuth, refreshAuthIfHadSession } from './lib/stores/auth';
  import { desktopAuthPortFromLocation, desktopAuthReturnPath, desktopAuthStateFromLocation } from './lib/auth/api';
  import { apiBase } from './lib/types';
  import { redeemProjectShare, type CloudProject } from './lib/cloud/api';
  import { productChrome } from './lib/product/features';
  import CloudProjectsModal from './components/CloudProjectsModal.svelte';
  import OfferAcceptModal from './components/OfferAcceptModal.svelte';
  import LoginPanel from './components/LoginPanel.svelte';
  import { reportToastError, setToastHandler, toastStateFrom, type ToastOpts, type ToastState } from './lib/toast';
  import { refreshRecentFiles } from './lib/fs/recent-files';
  import { isDirectoryPermissionDenied } from './lib/fs/idb';
  import { t } from './lib/i18n';

  let booting = $state(true);
  let bootGen = 0;
  let shareLoginOpen = $state(false);
  let shareNext = $state('/');
  let shareToken = $state<string | null>(null);
  let desktopAuthOpen = $state(false);
  let desktopAuthState = $state<string | null>(null);
  let desktopAuthPort = $state<number | null>(null);
  let recent = $state<RecentProject[]>([]);
  let folderAccess = $state<RecentProject | null>(null);
  let cloudModalOpen = $state(false);
  let toast = $state<ToastState | null>(null);
  let confirmMsg = $state<string | null>(null);
  let confirmResolve: ((v: boolean) => void) | null = null;

  function showToast(message: string, opts?: ToastOpts) {
    toast = toastStateFrom(message, opts);
  }

  async function refreshRecent() {
    try {
      recent = await listRecentProjects();
    } catch {
      recent = [];
    }
    await refreshRecentFiles();
  }

  function shareTokenFromPath(): string | null {
    const m = window.location.pathname.match(/^\/project\/share\/([0-9a-fA-F-]{36})\/?$/);
    return m?.[1] ?? null;
  }

  async function acceptShare(token: string) {
    try {
      const project = await redeemProjectShare(token);
      shareLoginOpen = false;
      shareToken = null;
      history.replaceState(null, '', '/');
      await openCloudProject(project.id, project.name, project.updated_at);
      await refreshRecent();
    } catch (e) {
      shareLoginOpen = false;
      shareToken = null;
      history.replaceState(null, '', '/');
      reportToastError(showToast, e);
    }
  }

  function continueDesktopAuth(state: string, port: number | null) {
    const url = new URL(`${apiBase()}/desktop-auth`);
    url.searchParams.set('state', state);
    if (port) url.searchParams.set('port', String(port));
    window.location.assign(url.toString());
  }

  function cancelOpening() {
    bootGen += 1;
    booting = false;
    cancelProjectOpen();
  }

  onMount(() => {
    setToastHandler(showToast);
    const gen = ++bootGen;
    const alive = () => gen === bootGen;
    void (async () => {
      try {
        if (isDesktop()) {
          const { setDesktopAuthErrorHandler, startDesktopAuthListener } = await import('./lib/auth/desktop-login');
          if (!alive()) return;
          setDesktopAuthErrorHandler((err) => reportToastError(showToast, err));
          startDesktopAuthListener(() => {
            if (shareToken) void acceptShare(shareToken);
          });
        }
        const desktopState = isDesktop() ? null : desktopAuthStateFromLocation(window.location.search);
        if (desktopState) {
          desktopAuthState = desktopState;
          desktopAuthPort = desktopAuthPortFromLocation(window.location.search);
          await refreshAuth();
          if (!alive()) return;
          if (get(authState).status === 'authenticated') {
            continueDesktopAuth(desktopState, desktopAuthPort);
            return;
          }
          desktopAuthOpen = true;
          return;
        }
        const token = shareTokenFromPath();
        if (token) {
          shareToken = token;
          shareNext = window.location.pathname;
          await refreshAuth();
          if (!alive()) return;
          if (get(authState).status === 'authenticated') {
            await acceptShare(token);
          } else if (isDesktop()) {
            try {
              const { openDesktopLogin } = await import('./lib/auth/desktop-login');
              if (!alive()) return;
              await openDesktopLogin();
            } catch (e) {
              if (alive()) reportToastError(showToast, e);
            }
          } else {
            shareLoginOpen = true;
          }
          if (!alive()) return;
          void refreshRecent();
        } else if (new URLSearchParams(window.location.search).has('content')) {
          const contentParam = new URLSearchParams(window.location.search).get('content') ?? '';
          history.replaceState(null, '', window.location.pathname);
          try {
            if (!alive()) return;
            if (contentParam.trim()) {
              const prepared = prepareInitialContent(contentParam);
              await createMemoryProject({
                initialFile: { name: prepared.filename, content: prepared.content },
              });
            } else {
              await createMemoryProject();
            }
          } catch (e) {
            if (alive()) reportToastError(showToast, e);
          }
          if (!alive()) return;
          void refreshRecent();
        } else if (isDesktop()) {
          const { startupProject } = await import('./lib/fs/tauri-workspace');
          if (!alive()) return;
          const startup = await startupProject();
          if (!alive()) return;
          if (startup) {
            try {
              await refreshAuthIfHadSession();
              if (!alive()) return;
              await openStartupProject(startup);
            } catch (e) {
              if (!alive()) return;
              reportToastError(showToast, e);
              await tryRestoreProject();
            }
          } else {
            await refreshAuthIfHadSession();
            if (!alive()) return;
            await tryRestoreProject();
          }
          if (!alive()) return;
          void refreshRecent();
        } else {
          await refreshAuthIfHadSession();
          if (!alive()) return;
          await tryRestoreProject();
          if (!alive()) return;
          void refreshRecent();
        }
      } catch (e) {
        if (alive()) reportToastError(showToast, e);
      } finally {
        if (alive()) booting = false;
        window.addEventListener('ai-coder:quota', ((e: CustomEvent<string>) => {
          showToast(e.detail);
        }) as EventListener);
      }
    })();
    return () => setToastHandler(null);
  });

  $effect(() => {
    applyAppearance($ui);
  });

  async function handleCreate() {
    try {
      await createMemoryProject();
      await refreshRecent();
    } catch (e) {
      reportToastError(showToast, e);
    }
  }

  async function handleOpen() {
    try {
      await openProject();
      await refreshRecent();
    } catch (e) {
      reportToastError(showToast, e);
    }
  }

  function handleOpenCloudList() {
    cloudModalOpen = true;
  }

  async function handleWelcomeCloudOpen(project: CloudProject) {
    cloudModalOpen = false;
    try {
      await openCloudProject(project.id, project.name, project.updated_at);
      await refreshRecent();
    } catch (e) {
      reportToastError(showToast, e);
    }
  }

  async function handleWelcomeCloudDownload(project: CloudProject) {
    cloudModalOpen = false;
    try {
      await downloadRemoteArchiveToPc(project.id, project.name);
      showToast($t('shell.toast.archiveDownloaded'));
    } catch (e) {
      reportToastError(showToast, e);
    }
  }

  async function handleForgetRecent(project: RecentProject) {
    try {
      await forgetRecentProject(project);
      await refreshRecent();
    } catch (e) {
      reportToastError(showToast, e);
    }
  }

  async function handleOpenRecent(project: RecentProject) {
    try {
      await openRecentProject(project);
      await refreshRecent();
    } catch (e) {
      if (isDirectoryPermissionDenied(e) && project.kind === 'local') {
        folderAccess = project;
        return;
      }
      reportToastError(showToast, e);
      await refreshRecent();
    }
  }

  async function chooseDeniedFolder() {
    const project = folderAccess;
    if (!project) return;
    try {
      const opened = await reopenRecentLocalFolder(project);
      folderAccess = null;
      if (opened) await refreshRecent();
    } catch (e) {
      reportToastError(showToast, e);
    }
  }

  async function handleChangeProject() {
    try {
      await changeProject();
      await refreshRecent();
    } catch (e) {
      reportToastError(showToast, e);
    }
  }

  async function handleCloseProject() {
    try {
      await closeProject();
      await refreshRecent();
    } catch (e) {
      reportToastError(showToast, e);
    }
  }

  function askConfirm(message: string): Promise<boolean> {
    confirmMsg = message;
    return new Promise((resolve) => {
      confirmResolve = resolve;
    });
  }

  function resolveConfirm(v: boolean) {
    confirmResolve?.(v);
    confirmResolve = null;
    confirmMsg = null;
  }

  $effect(() => {
    if (!toast || toast.sticky) return;
    const timer = setTimeout(() => (toast = null), toast.durationMs ?? 4200);
    return () => clearTimeout(timer);
  });
</script>

{#if booting}
  <div class="boot" role="status" aria-live="polite" aria-busy="true">
    <img class="boot-logo" src="/favicon.svg" width="64" height="64" alt="" />
    <div class="boot-text">
      {$workspaceBusy ?? ($workspaceName ? openingProjectMessage($workspaceName) : $t('shell.loading'))}
    </div>
    <button class="boot-cancel" type="button" onclick={cancelOpening}>{$t('shell.action.cancel')}</button>
  </div>
{:else if !$fsReady}
  <Welcome
    {recent}
    onCreate={handleCreate}
    onOpen={handleOpen}
    onOpenRecent={handleOpenRecent}
    onForgetRecent={(project) => void handleForgetRecent(project)}
    onOpenCloud={handleOpenCloudList}
  />
  {#if $productChrome}
    <CloudProjectsModal
      open={cloudModalOpen}
      onClose={() => (cloudModalOpen = false)}
      onOpen={(project) => void handleWelcomeCloudOpen(project)}
      onDownload={(project) => void handleWelcomeCloudDownload(project)}
      onToast={showToast}
    />
  {/if}
{:else}
  <IdeShell
    {recent}
    onChangeProject={() => void handleChangeProject()}
    onOpenRecent={handleOpenRecent}
    onRefreshRecent={refreshRecent}
    onCloseProject={() => void handleCloseProject()}
    onConfirm={askConfirm}
    onToast={showToast}
  />
{/if}

<Dialog open={!!confirmMsg} title={$t('shell.confirm.title')} onClose={() => resolveConfirm(false)}>
  <p class="confirm-text">{confirmMsg}</p>
  <div class="dialog-actions">
    <button class="btn btn-ghost" type="button" onclick={() => resolveConfirm(false)}>{$t('shell.action.cancel')}</button>
    <button class="btn" type="button" onclick={() => resolveConfirm(true)}>{$t('shell.action.confirm')}</button>
  </div>
</Dialog>

<Dialog open={!!folderAccess} title={$t('shell.folderAccess.title')} onClose={() => (folderAccess = null)}>
  <p class="confirm-text">
    {$t('shell.folderAccess.body', { name: folderAccess?.name ?? '' })}
  </p>
  <div class="dialog-actions">
    <button class="btn btn-ghost" type="button" onclick={() => (folderAccess = null)}>{$t('shell.action.cancel')}</button>
    <button class="btn" type="button" onclick={() => void chooseDeniedFolder()}>{$t('shell.folderAccess.choose')}</button>
  </div>
</Dialog>

{#if toast}
  <div
    class="toast"
    class:toast-error={toast.variant === 'error'}
    class:toast-info={toast.variant === 'info'}
    class:toast-top-left={toast.position === 'top-left'}
    class:toast-top-center={toast.position === 'top-center'}
    class:toast-top-right={toast.position === 'top-right'}
    class:toast-bottom-left={toast.position === 'bottom-left'}
    class:toast-bottom-center={toast.position === 'bottom-center'}
    class:toast-bottom-right={toast.position === 'bottom-right'}
    role={toast.variant === 'error' ? 'alert' : 'status'}
  >
    <span class="toast-text">{toast.text}</span>
    {#if toast.action}
      <button
        class="toast-action"
        type="button"
        onclick={() => {
          toast?.action?.onClick();
          toast = null;
        }}
      >
        {toast.action.label}
      </button>
    {/if}
    {#if toast.sticky || toast.action}
      <button
        class="toast-close"
        type="button"
        title={$t('shell.action.close')}
        aria-label={$t('shell.action.close')}
        onclick={() => (toast = null)}
      >
        <X size={14} />
      </button>
    {/if}
  </div>
{/if}

<Dialog open={desktopAuthOpen} title={$t('shell.login.title')} onClose={() => (desktopAuthOpen = false)}>
  <LoginPanel
    next={desktopAuthState ? desktopAuthReturnPath(desktopAuthState, desktopAuthPort) : '/'}
    lead={$t('shell.login.leadDesktopProfile')}
    onSuccess={() => {
      if (desktopAuthState) continueDesktopAuth(desktopAuthState, desktopAuthPort);
    }}
  />
</Dialog>

<Dialog open={shareLoginOpen} title={$t('shell.login.title')} onClose={() => (shareLoginOpen = false)}>
  <LoginPanel
    next={shareNext}
    lead={$t('shell.login.leadShare')}
    onSuccess={() => {
      if (shareToken) void acceptShare(shareToken);
    }}
  />
</Dialog>

<OfferAcceptModal />

{#if $workspaceBusy && !booting && !($syncProgress && $fsReady)}
  <div class="busy-overlay" role="status" aria-live="polite" aria-busy="true">
    <img class="busy-logo" src="/favicon.svg" width="64" height="64" alt="" />
    <div class="busy-text">{$workspaceBusy}</div>
    <button class="boot-cancel" type="button" onclick={cancelOpening}>{$t('shell.action.cancel')}</button>
  </div>
{/if}

<style>
  .boot {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1rem;
    color: var(--fg-muted);
  }

  .boot-logo,
  .busy-logo {
    display: block;
    border-radius: 14px;
    animation: boot-pulse 1.4s ease-in-out infinite;
  }

  .boot-text,
  .busy-text {
    font-size: 0.95rem;
    text-align: center;
    max-width: min(360px, 90vw);
    padding: 0 1rem;
  }

  .boot-cancel {
    appearance: none;
    margin-top: 0.25rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: transparent;
    color: var(--fg);
    padding: 0.4rem 0.95rem;
    font: inherit;
    cursor: pointer;
  }

  .boot-cancel:hover {
    background: color-mix(in srgb, var(--fg) 8%, transparent);
  }

  .busy-overlay {
    position: fixed;
    inset: 0;
    z-index: 80;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1rem;
    background: var(--bg);
    color: var(--fg);
  }

  @keyframes boot-pulse {
    0%,
    100% {
      opacity: 0.55;
      transform: scale(0.94);
    }
    50% {
      opacity: 1;
      transform: scale(1);
    }
  }

  .confirm-text {
    color: var(--fg-muted);
    line-height: 1.5;
  }

  .toast {
    position: fixed;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    color: var(--fg);
    padding: 0.7rem 1rem;
    border-radius: 999px;
    box-shadow: var(--shadow);
    z-index: 1500;
    max-width: min(90vw, 520px);
    font-size: 0.85rem;
    display: flex;
    align-items: center;
    gap: 0.55rem;
  }

  .toast-bottom-center {
    bottom: 1.25rem;
    inset-inline: 0;
    width: fit-content;
    margin-inline: auto;
  }
  .toast-top-center {
    top: 1.25rem;
    inset-inline: 0;
    width: fit-content;
    margin-inline: auto;
  }
  .toast-bottom-left {
    bottom: 1.25rem;
    left: 1.25rem;
  }
  .toast-bottom-right {
    bottom: 1.25rem;
    right: 1.25rem;
  }
  .toast-top-left {
    top: 1.25rem;
    left: 1.25rem;
  }
  .toast-top-right {
    top: 1.25rem;
    right: 1.25rem;
  }

  .toast-error {
    background: color-mix(in srgb, var(--danger) 88%, var(--bg));
    border-color: color-mix(in srgb, var(--danger) 55%, var(--border));
    color: #fff;
    border-radius: 12px;
  }

  .toast-info {
    border-radius: 12px;
    max-width: min(92vw, 560px);
  }

  .toast-text {
    flex: 1;
    min-width: 0;
    white-space: pre-wrap;
    line-height: 1.4;
  }

  .toast-action {
    flex-shrink: 0;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 16%, var(--bg));
    color: var(--fg);
    padding: 0.25rem 0.7rem;
    font-size: 0.8rem;
    cursor: pointer;
  }

  .toast-action:hover {
    background: color-mix(in srgb, var(--accent) 28%, var(--bg));
  }

  .toast-close {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border: none;
    border-radius: 999px;
    background: color-mix(in srgb, var(--fg) 12%, transparent);
    color: inherit;
    cursor: pointer;
  }

  .toast-error .toast-close {
    background: color-mix(in srgb, #fff 18%, transparent);
  }

  .toast-close:hover {
    background: color-mix(in srgb, var(--fg) 22%, transparent);
  }

  .toast-error .toast-close:hover {
    background: color-mix(in srgb, #fff 28%, transparent);
  }

  @media (max-width: 960px) {
    .toast {
      flex-wrap: wrap;
      align-items: center;
      box-sizing: border-box;
      width: min(92vw, 520px);
      max-width: calc(100vw - 2.5rem);
      border-radius: 12px;
    }

    .toast-text {
      flex: 1 1 100%;
    }

    .toast-action,
    .toast-close:first-of-type {
      margin-left: auto;
    }
  }
</style>

<script lang="ts">
  import { onMount } from 'svelte';
  import {
    ChevronDown,
    ChevronRight,
    Cloud,
    Download,
    File,
    FolderDown,
    FolderOpen,
    FolderX,
    Info,
    LogOut,
    RefreshCw,
    Save,
    Settings,
    Terminal,
  } from 'lucide-svelte';
  import { t } from '../lib/i18n';
  import { isDesktop } from '../lib/platform/detect';
  import { productChrome } from '../lib/product/features';
  import ProductCloudMenu from './ProductCloudMenu.svelte';
  import ProductOpenCloudItem from './ProductOpenCloudItem.svelte';
  import ProductReportIssueItem from './ProductReportIssueItem.svelte';
  import type { WorkspaceMode } from '../lib/cloud/types';
  import type { RecentFile } from '../lib/fs/recent-files';
  import type { RecentProject } from '../lib/fs/store';

  let {
    recentCloud = [],
    recentLocal = [],
    recentFiles = [],
    workspaceMode,
    cloudProjectId = null,
    savingCloud = false,
    canSaveFile = false,
    onOpenFolder,
    onOpenCloud,
    onOpenRecent,
    onOpenRecentFile,
    onSaveFile,
    onSaveProject,
    onImportCloud,
    onSyncCloud,
    onReloadCloud,
    onExportArchive,
    onExportProject,
    onShare,
    onCloseProject,
    onReloadProject,
    onQuit,
    onSettings,
    onAbout,
    onReport,
    onToggleTerminal,
  }: {
    recentCloud?: Extract<RecentProject, { kind: 'cloud' }>[];
    recentLocal?: Extract<RecentProject, { kind: 'local' }>[];
    recentFiles?: RecentFile[];
    workspaceMode: WorkspaceMode;
    cloudProjectId?: string | null;
    savingCloud?: boolean;
    canSaveFile?: boolean;
    onOpenFolder: () => void;
    onOpenCloud: () => void;
    onOpenRecent: (project: RecentProject) => void;
    onOpenRecentFile: (file: RecentFile) => void;
    onSaveFile: () => void;
    onSaveProject: () => void;
    onImportCloud: () => void;
    onSyncCloud: () => void;
    onReloadCloud: () => void;
    onExportArchive: () => void;
    onExportProject: () => void;
    onShare: () => void;
    onCloseProject: () => void;
    onReloadProject?: () => void;
    onQuit?: () => void;
    onSettings: () => void;
    onAbout: () => void;
    onReport: () => void;
    onToggleTerminal: () => void;
  } = $props();

  const desktop = isDesktop();
  const saveShortcut =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘S' : 'Ctrl+S';
  let open = $state(false);
  let recentOpen = $state(false);
  let recentFilesOpen = $state(false);
  let wrapEl = $state<HTMLDivElement | null>(null);

  const hasRecentProjects = $derived(($productChrome ? recentCloud.length : 0) > 0 || recentLocal.length > 0);
  const hasRecentFiles = $derived(recentFiles.length > 0);

  function close() {
    open = false;
    recentOpen = false;
    recentFilesOpen = false;
  }

  function toggle() {
    open = !open;
    if (!open) {
      recentOpen = false;
      recentFilesOpen = false;
    }
  }

  function run(fn: () => void) {
    close();
    fn();
  }

  onMount(() => {
    const onPointer = (e: PointerEvent) => {
      if (open && wrapEl && !wrapEl.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) close();
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey);
    };
  });
</script>

<div class="brand-wrap" bind:this={wrapEl}>
  <button
    class="brand"
    type="button"
    aria-label={$t('shell.menu.label')}
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={toggle}
  >
    <img class="brand-mark" src="/menu.svg" alt="" width="22" height="22" />
    <span class="brand-chevron"><ChevronDown size={14} /></span>
  </button>
  {#if open}
    <div class="brand-menu" role="menu">
      <button class="brand-item" type="button" role="menuitem" onclick={() => run(onOpenFolder)}>
        <FolderOpen size={14} /> {$t('shell.menu.openFolder')}
      </button>
      <ProductOpenCloudItem variant="menu" onOpen={() => run(onOpenCloud)} />
      {#if hasRecentProjects || hasRecentFiles}
        <div class="brand-divider" role="separator"></div>
        {#if hasRecentProjects}
          <div class="brand-submenu-wrap">
            <button
              class="brand-item brand-submenu-trigger"
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={recentOpen}
              onclick={() => (recentOpen = !recentOpen)}
            >
              <span>{$t('shell.menu.recentProjects')}</span>
              <ChevronRight size={14} />
            </button>
            <div class="brand-submenu brand-submenu-scroll" class:open={recentOpen} role="menu">
              {#if $productChrome && recentCloud.length}
                <div class="brand-section-label"><Cloud size={12} /> {$t('shell.group.cloud')}</div>
                {#each recentCloud as project (project.projectId)}
                  <button
                    class="brand-item brand-recent"
                    type="button"
                    role="menuitem"
                    title={project.name}
                    onclick={() => run(() => onOpenRecent(project))}
                  >
                    <Cloud size={14} />
                    <span>{project.name}</span>
                  </button>
                {/each}
              {/if}
              {#if recentLocal.length}
                <div class="brand-section-label"><FolderOpen size={12} /> {$t('shell.group.local')}</div>
                {#each recentLocal as project (project.projectId)}
                  <button
                    class="brand-item brand-recent"
                    type="button"
                    role="menuitem"
                    title={project.name}
                    onclick={() => run(() => onOpenRecent(project))}
                  >
                    <FolderOpen size={14} />
                    <span>{project.name}</span>
                  </button>
                {/each}
              {/if}
            </div>
          </div>
        {/if}
        {#if hasRecentFiles}
          <div class="brand-submenu-wrap">
            <button
              class="brand-item brand-submenu-trigger"
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={recentFilesOpen}
              onclick={() => (recentFilesOpen = !recentFilesOpen)}
            >
              <span>{$t('shell.menu.recentFiles')}</span>
              <ChevronRight size={14} />
            </button>
            <div class="brand-submenu brand-submenu-scroll" class:open={recentFilesOpen} role="menu">
              {#each recentFiles as file (`${file.projectKey}:${file.path}`)}
                <button
                  class="brand-item brand-recent"
                  type="button"
                  role="menuitem"
                  title={`${file.projectName}: ${file.path}`}
                  onclick={() => run(() => onOpenRecentFile(file))}
                >
                  <File size={14} />
                  <span class="brand-recent-file">
                    <span class="brand-recent-path">{file.path}</span>
                    {#if file.projectName}
                      <span class="brand-recent-project">{file.projectName}</span>
                    {/if}
                  </span>
                </button>
              {/each}
            </div>
          </div>
        {/if}
        <div class="brand-divider" role="separator"></div>
      {/if}
      <button
        class="brand-item"
        type="button"
        role="menuitem"
        disabled={!canSaveFile}
        onclick={() => run(onSaveFile)}
      >
        <Save size={14} />
        <span>{$t('shell.action.save')}</span>
        <span class="brand-kbd">{saveShortcut}</span>
      </button>
      {#if workspaceMode === 'cloud'}
        <button class="brand-item" type="button" role="menuitem" onclick={() => run(onSaveProject)}>
          <FolderDown size={14} />
          <span>{$t('shell.menu.saveProject')}</span>
        </button>
      {/if}
      <ProductCloudMenu
        {workspaceMode}
        {cloudProjectId}
        {savingCloud}
        onImportCloud={() => run(onImportCloud)}
        onSyncCloud={() => run(onSyncCloud)}
        onReloadCloud={() => run(onReloadCloud)}
        onShare={() => run(onShare)}
      />
      {#if desktop}
        <button class="brand-item" type="button" role="menuitem" onclick={() => run(onExportProject)}>
          <Download size={14} /> {$t('shell.menu.export')}
        </button>
      {:else if workspaceMode === 'cloud'}
        <button class="brand-item" type="button" role="menuitem" onclick={() => run(onExportArchive)}>
          <Download size={14} /> {$t('shell.menu.downloadPc')}
        </button>
      {/if}
      {#if desktop && onReloadProject}
        <button class="brand-item" type="button" role="menuitem" onclick={() => run(onReloadProject)}>
          <RefreshCw size={14} /> {$t('shell.menu.reloadProject')}
        </button>
      {/if}
      <button class="brand-item" type="button" role="menuitem" onclick={() => run(onCloseProject)}>
        <FolderX size={14} /> {$t('shell.menu.closeProject')}
      </button>
      <button class="brand-item" type="button" role="menuitem" onclick={() => run(onSettings)}>
        <Settings size={14} /> {$t('shell.action.settings')}
      </button>
      <button class="brand-item" type="button" role="menuitem" onclick={() => run(onAbout)}>
        <Info size={14} /> {$t('shell.menu.about')}
      </button>
      <ProductReportIssueItem onReport={() => run(onReport)} />
      {#if desktop && onQuit}
        <button class="brand-item" type="button" role="menuitem" onclick={() => run(onQuit)}>
          <LogOut size={14} /> {$t('shell.menu.quit')}
        </button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .brand-wrap {
    position: relative;
    flex-shrink: 0;
  }

  .brand {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    margin: 0;
    padding: 0.25rem 0.4rem;
    border: none;
    border-radius: 6px;
    background: transparent;
    font: inherit;
    font-weight: 700;
    letter-spacing: -0.03em;
    color: var(--accent-hover);
    cursor: pointer;
  }

  .brand-mark {
    display: block;
    width: 22px;
    height: 22px;
  }

  .brand:hover {
    background: var(--bg-hover, rgba(255, 255, 255, 0.06));
  }

  .brand:focus-visible {
    outline: 2px solid var(--accent-hover);
    outline-offset: 1px;
  }

  .brand-chevron {
    display: inline-flex;
    opacity: 0.7;
  }

  .brand-menu {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 40;
    min-width: 15rem;
    padding: 0.35rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  }

  :global(.brand-item) {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    margin: 0;
    padding: 0.45rem 0.55rem;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.85rem;
    text-align: left;
    cursor: pointer;
  }

  :global(.brand-item:hover:not(:disabled)) {
    background: var(--bg-hover, rgba(255, 255, 255, 0.06));
  }

  :global(.brand-item:disabled) {
    opacity: 0.45;
    cursor: default;
  }

  .brand-kbd {
    margin-left: auto;
    color: var(--fg-muted);
    font-size: 0.75rem;
  }

  .brand-divider {
    height: 1px;
    margin: 0.35rem 0.25rem;
    background: var(--border);
  }

  :global(.brand-submenu-wrap) {
    position: relative;
  }

  :global(.brand-submenu-trigger) {
    justify-content: space-between;
  }

  :global(.brand-submenu-label) {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }

  :global(.brand-submenu) {
    position: absolute;
    top: -0.35rem;
    left: calc(100% - 0.1rem);
    z-index: 41;
    display: none;
    width: max-content;
    min-width: 15rem;
    max-width: min(28rem, calc(100vw - 16px));
    padding: 0.35rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
    overflow-x: clip;
  }

  :global(.brand-submenu .brand-item) {
    width: auto;
    max-width: 100%;
    min-width: 0;
    white-space: nowrap;
  }

  :global(.brand-submenu .brand-item svg) {
    flex-shrink: 0;
  }

  :global(.brand-submenu.open),
  :global(.brand-submenu-wrap:hover .brand-submenu),
  :global(.brand-submenu-wrap:focus-within .brand-submenu) {
    display: flex;
    flex-direction: column;
  }

  .brand-section-label {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.25rem 0.55rem 0.15rem;
    color: var(--fg-muted);
    font-size: 0.68rem;
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }

  .brand-recent > span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .brand-submenu-scroll {
    max-height: min(24rem, 70vh);
    overflow-y: auto;
  }

  .brand-submenu .brand-recent {
    min-width: 0;
  }

  .brand-recent-file {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 0.05rem;
    line-height: 1.25;
  }

  .brand-recent-path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .brand-recent-project {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg-muted);
    font-size: 0.7rem;
  }
</style>

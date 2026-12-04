<script lang="ts">
  import { Plus } from 'lucide-svelte';
  import { fsStore, refreshTree, type AnyWorkspaceFs } from '../../lib/fs/store';
  import { isDesktop } from '../../lib/platform/detect';
  import Dialog from '../Dialog.svelte';
  import {
    MCP_CONFIG_PATH,
    emptyMcpConfig,
    mcpServerRows,
    mergeMcpPaste,
    parseMcpConfig,
    serializeMcpConfig,
    setServerDisabled,
    type McpConfig,
  } from '../../lib/mcp/config';
  import { bindMcpWorkspaceWatch, mcpRuntime, setMcpServerRunning } from '../../lib/mcp/client';
  import { t, tr } from '../../lib/i18n';

  let config = $state<McpConfig>(emptyMcpConfig());
  let loadError = $state('');
  let formError = $state('');
  let dialogOpen = $state(false);
  let paste = $state('');
  let pasteError = $state('');
  let busyName = $state('');
  let generation = 0;

  const desktop = isDesktop();
  const rows = $derived(mcpServerRows(config));

  $effect(() => {
    const current = $fsStore;
    const gen = ++generation;
    void load(current, gen);
  });

  function rootOf(fs: AnyWorkspaceFs | null): string {
    if (fs && 'rootPath' in fs && typeof fs.rootPath === 'string') return fs.rootPath;
    return '';
  }

  async function load(fs: AnyWorkspaceFs | null, gen: number) {
    bindMcpWorkspaceWatch();
    if (!fs) {
      if (gen !== generation) return;
      config = emptyMcpConfig();
      loadError = '';
      return;
    }
    try {
      if (!(await fs.exists(MCP_CONFIG_PATH))) {
        if (gen !== generation) return;
        config = emptyMcpConfig();
        loadError = '';
        return;
      }
      const text = await fs.readFile(MCP_CONFIG_PATH);
      const parsed = parseMcpConfig(text);
      if (gen !== generation) return;
      if (!parsed.ok) {
        loadError = parsed.error;
        config = emptyMcpConfig();
        return;
      }
      config = parsed.config;
      loadError = '';
      const root = rootOf(fs);
      if (desktop && root) {
        for (const row of mcpServerRows(parsed.config)) {
          if (row.disabled || row.remote) continue;
          void setMcpServerRunning(root, row.name, parsed.config.mcpServers[row.name], true);
        }
      }
    } catch (error) {
      if (gen !== generation) return;
      loadError = error instanceof Error ? error.message : tr('settings.mcp.readFailed');
    }
  }

  async function writeConfig(next: McpConfig): Promise<boolean> {
    const fs = $fsStore;
    if (!fs) {
      formError = tr('settings.mcp.openProject');
      return false;
    }
    try {
      await fs.writeFile(MCP_CONFIG_PATH, serializeMcpConfig(next), true);
      config = next;
      loadError = '';
      formError = '';
      await refreshTree().catch(() => undefined);
      return true;
    } catch (error) {
      formError = error instanceof Error ? error.message : tr('settings.mcp.writeFailed');
      return false;
    }
  }

  async function toggle(name: string) {
    const server = config.mcpServers[name];
    const root = rootOf($fsStore);
    if (!server || !desktop || !root || busyName) return;
    const disabled = server.disabled !== true;
    const next = setServerDisabled(config, name, disabled);
    busyName = name;
    try {
      if (!(await writeConfig(next))) return;
      await setMcpServerRunning(root, name, next.mcpServers[name], !disabled);
    } finally {
      busyName = '';
    }
  }

  async function addServer() {
    if (loadError) {
      pasteError = tr('settings.mcp.pasteBroken');
      return;
    }
    const merged = mergeMcpPaste(config, paste);
    if (!merged.ok) {
      pasteError = merged.error;
      return;
    }
    if (!(await writeConfig(merged.config))) {
      pasteError = formError;
      return;
    }
    const root = rootOf($fsStore);
    if (desktop && root) {
      for (const row of mcpServerRows(merged.config)) {
        if (row.disabled || row.remote) continue;
        void setMcpServerRunning(root, row.name, merged.config.mcpServers[row.name], true);
      }
    }
    paste = '';
    pasteError = '';
    dialogOpen = false;
  }

  function statusText(
    disabled: boolean,
    remote: boolean,
    root: string,
    runtime: { state: string; toolCount: number; error?: string } | undefined,
  ): string {
    if (remote) return $t('settings.mcp.status.remote');
    if (disabled) return $t('settings.mcp.status.disabled');
    if (!desktop) return $t('settings.mcp.status.inFile');
    if (!root) return $t('settings.mcp.status.noFolder');
    if (!runtime) return $t('settings.mcp.status.enabled');
    if (runtime?.state === 'connecting') return $t('settings.mcp.status.connecting');
    if (runtime?.state === 'error') return runtime.error || $t('settings.mcp.status.connectFailed');
    if (runtime?.state === 'ready') {
      return runtime.toolCount
        ? $t('settings.mcp.status.readyCount', { count: runtime.toolCount })
        : $t('settings.mcp.status.ready');
    }
    return $t('settings.mcp.status.enabled');
  }
</script>

<section class="mcp">
  <div class="mcp-head">
    <h3>MCP</h3>
    <button
      type="button"
      class="btn btn-sm"
      disabled={!$fsStore || !!loadError}
      onclick={() => {
        pasteError = '';
        dialogOpen = true;
      }}
    >
      <Plus size={16} />
      {$t('settings.mcp.add')}
    </button>
  </div>
  <p class="hint">
    {#if !desktop}
      {$t('settings.mcp.hint.web')}
    {:else if !$fsStore}
      {$t('settings.mcp.hint.open')}
    {:else if !rootOf($fsStore)}
      {$t('settings.mcp.hint.noFolder')}
    {:else}
      {$t('settings.mcp.hint.desktop')}
    {/if}
  </p>
  {#if loadError}
    <p class="mcp-error">{loadError}</p>
  {:else if formError}
    <p class="mcp-error">{formError}</p>
  {/if}
  {#if rows.length === 0 && !loadError}
    <p class="hint">{$t('settings.mcp.empty')}</p>
  {/if}
  <ul class="mcp-list">
    {#each rows as row (row.name)}
      <li>
        <div class="mcp-name">
          <span>{row.name}</span>
          {#if row.commandLine}
            <span class="hint mcp-cmd">{row.commandLine}</span>
          {/if}
          <span class="hint">{statusText(row.disabled, row.remote, rootOf($fsStore), $mcpRuntime[row.name])}</span>
        </div>
        <button
          type="button"
          class="btn btn-sm btn-ghost"
          disabled={!desktop || !rootOf($fsStore) || row.remote || busyName === row.name}
          onclick={() => toggle(row.name)}
        >
          {row.disabled ? $t('settings.mcp.enable') : $t('settings.mcp.disable')}
        </button>
      </li>
    {/each}
  </ul>
</section>

<Dialog
  open={dialogOpen}
  title={$t('settings.mcp.dialogTitle')}
  wide
  onClose={() => {
    dialogOpen = false;
    pasteError = '';
  }}
>
  <label class="field">
    <span class="field-label">JSON</span>
    <textarea
      rows="10"
      spellcheck="false"
      bind:value={paste}
      placeholder={'{"mcpServers":{"github":{"command":"npx","args":["-y","server"]}}}' }
    ></textarea>
    <span class="hint">
      {$t('settings.mcp.pasteHint')}
    </span>
  </label>
  {#if pasteError}
    <p class="mcp-error">{pasteError}</p>
  {/if}
  <div class="mcp-actions">
    <button type="button" class="btn btn-sm btn-ghost" onclick={() => (dialogOpen = false)}>{$t('settings.common.cancel')}</button>
    <button type="button" class="btn btn-sm" onclick={() => addServer()}>{$t('settings.common.add')}</button>
  </div>
</Dialog>

<style>
  .mcp {
    margin-top: 1.5rem;
    max-width: 40rem;
  }

  .mcp-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }

  h3 {
    margin: 0;
    font-size: 0.95rem;
  }

  .hint {
    color: var(--fg-muted);
    font-size: 0.75rem;
    line-height: 1.4;
  }

  .mcp-list {
    list-style: none;
    margin: 0.75rem 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .mcp-list li {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.75rem;
    padding-top: 0.6rem;
    border-top: 1px solid var(--border);
  }

  .mcp-name {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .mcp-cmd {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .mcp-error {
    margin: 0.5rem 0 0;
    color: var(--danger);
    font-size: 0.8rem;
  }

  .mcp-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 0.75rem;
  }

  textarea {
    width: 100%;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.8rem;
  }
</style>

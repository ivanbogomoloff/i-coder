<script lang="ts">
  import { Settings } from 'lucide-svelte';
  import { get } from 'svelte/store';
  import Dialog from './Dialog.svelte';
  import SettingsSelect from './SettingsSelect.svelte';
  import { lspStatus } from '../lib/lsp/session';
  import { currentProjectKey } from '../lib/stores/project-history';
  import {
    frameworkPrefs,
    phpDetect,
    saveFrameworkPrefs,
    type FrameworkPrefs,
    type LaravelPhpMode,
  } from '../lib/php/prefs';
  import { t } from '../lib/i18n';

  type FrameworkId = 'symfony' | 'laravel';

  const phpModes = $derived<{ id: LaravelPhpMode; label: string }[]>([
    { id: 'local', label: $t('settings.frameworks.php.local') },
    { id: 'sail', label: $t('settings.frameworks.php.sail') },
    { id: 'docker', label: $t('settings.frameworks.php.docker') },
  ]);

  const rows = $derived<{ id: FrameworkId; label: string; hint: string }[]>([
    {
      id: 'symfony',
      label: 'Symfony',
      hint: $t('settings.frameworks.symfony.hint'),
    },
    {
      id: 'laravel',
      label: 'Laravel',
      hint: $t('settings.frameworks.laravel.hint'),
    },
  ]);

  const projectKey = currentProjectKey();

  let editing = $state<FrameworkId | null>(null);
  let error = $state('');
  let pending = $state<FrameworkId | null>(null);
  let phpCommand = $state('');

  const editingRow = $derived(rows.find((row) => row.id === editing) ?? null);
  const laravelServer = $derived($lspStatus.laravel);

  function openFramework(id: FrameworkId) {
    phpCommand = get(frameworkPrefs).laravelPhpCommand;
    editing = id;
  }

  async function saveLaravel(patch: Partial<FrameworkPrefs>) {
    if (!projectKey) return;
    error = '';
    try {
      await saveFrameworkPrefs(projectKey, { ...get(frameworkPrefs), ...patch });
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function commitCommand() {
    const next = phpCommand.trim();
    if (next === get(frameworkPrefs).laravelPhpCommand) return;
    await saveLaravel({ laravelPhpCommand: next });
  }

  function closeDialog() {
    if (editing === 'laravel') void commitCommand();
    editing = null;
  }

  function laravelStatusText(): string {
    const st = laravelServer;
    if (!st || st.state === 'stopped') return '';
    switch (st.state) {
      case 'ready':
        return $t('settings.frameworks.laravelReady');
      case 'starting':
        return st.message || $t('settings.frameworks.starting');
      case 'error':
      case 'disabled':
        return st.message;
      default:
        return st.message;
    }
  }

  async function toggle(id: FrameworkId, on: boolean) {
    if (!projectKey) return;
    error = '';
    pending = id;
    try {
      await saveFrameworkPrefs(projectKey, { ...get(frameworkPrefs), [id]: on });
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      pending = null;
    }
  }
</script>

<section class="frameworks">
  <h3 class="frameworks-title">{$t('settings.project.section.frameworks')}</h3>

  {#if !projectKey}
    <p class="hint">{$t('settings.frameworks.open')}</p>
  {:else}
    <ul class="framework-list">
      {#each rows as row (row.id)}
        <li class="framework-row">
          <label class="framework-toggle">
            <input
              type="checkbox"
              checked={$frameworkPrefs[row.id]}
              disabled={pending === row.id}
              onchange={(e) => void toggle(row.id, (e.currentTarget as HTMLInputElement).checked)}
            />
            <span class="framework-name">
              <span class="check-label">{row.label}</span>
              <span class="hint">{row.hint}</span>
              {#if $phpDetect[row.id]}
                <span class="hint">{$t('settings.frameworks.detected')}</span>
              {/if}
            </span>
          </label>
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            aria-label={$t('settings.common.configureNamed', { name: row.label })}
            title={$t('settings.common.configure')}
            onclick={() => openFramework(row.id)}
          >
            <Settings size={14} />
          </button>
        </li>
      {/each}
    </ul>
    <p class="hint">{$t('settings.frameworks.enableHint')}</p>
  {/if}

  {#if error}
    <p class="frameworks-error">{error}</p>
  {/if}
</section>

{#if editingRow}
  <Dialog open wide={editing === 'laravel'} title={editingRow.label} onClose={closeDialog}>
    {#if editing === 'laravel'}
      <label class="lsp-toggle">
        <input
          type="checkbox"
          checked={$frameworkPrefs.laravelLsp}
          onchange={(e) => void saveLaravel({ laravelLsp: (e.currentTarget as HTMLInputElement).checked })}
        />
        <span>
          <span class="check-label">{$t('settings.frameworks.laravelLsp')}</span>
          <span class="hint">{$t('settings.frameworks.laravelLsp.hint')}</span>
        </span>
      </label>
      {#if $frameworkPrefs.laravelLsp}
        <SettingsSelect
          label={$t('settings.frameworks.phpEnv')}
          inline
          value={$frameworkPrefs.laravelPhpMode}
          options={phpModes}
          onChange={(id) => void saveLaravel({ laravelPhpMode: id, laravelPhpCommand: phpCommand.trim() })}
        />
        {#if $frameworkPrefs.laravelPhpMode === 'sail'}
          <p class="hint">{$t('settings.frameworks.sail')}</p>
        {:else}
          <label class="command-field">
            <span class="command-label">{$t('settings.frameworks.phpCommand')}</span>
            <input
              class="command-input"
              type="text"
              spellcheck="false"
              bind:value={phpCommand}
              placeholder={$frameworkPrefs.laravelPhpMode === 'docker'
                ? 'docker compose exec -T app php'
                : 'php'}
              onblur={() => void commitCommand()}
              onkeydown={(e) => {
                if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
              }}
            />
          </label>
          {#if $frameworkPrefs.laravelPhpMode === 'docker'}
            <p class="hint">
              {$t('settings.frameworks.docker.hint')}
            </p>
          {:else}
            <p class="hint">{$t('settings.frameworks.local.hint')}</p>
          {/if}
        {/if}
        {#if laravelStatusText()}
          <p class="hint" class:frameworks-error={laravelServer?.state === 'error'}>{laravelStatusText()}</p>
        {/if}
      {/if}
    {:else}
      <p class="dialog-text">
        {$t('settings.frameworks.noExtra')}
      </p>
    {/if}
    <div class="dialog-actions">
      <button class="btn" type="button" onclick={closeDialog}>{$t('settings.common.close')}</button>
    </div>
  </Dialog>
{/if}

<style>
  .frameworks-title {
    margin: 0 0 0.5rem;
    font-size: 0.95rem;
  }

  .framework-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .framework-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.4rem 0.5rem;
    border-radius: 6px;
    border: 1px solid transparent;
  }

  .framework-row:hover {
    border-color: var(--border);
  }

  .framework-toggle {
    display: flex;
    align-items: flex-start;
    gap: 0.6rem;
    cursor: pointer;
    min-width: 0;
  }

  .framework-toggle input {
    margin-top: 0.2rem;
    flex-shrink: 0;
  }

  .framework-name {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .framework-name .hint {
    font-size: 0.75rem;
    color: var(--fg-muted);
  }

  .frameworks-error {
    color: var(--danger);
    font-size: 0.85rem;
  }

  .dialog-text {
    margin: 0 0 1rem;
    line-height: 1.5;
    max-width: 28rem;
  }

  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    margin-top: 1rem;
  }

  .lsp-toggle {
    display: flex;
    align-items: flex-start;
    gap: 0.6rem;
    margin: 0 0 0.85rem;
    cursor: pointer;
  }

  .lsp-toggle input {
    margin-top: 0.2rem;
  }

  .command-field {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    margin: 0.75rem 0 0.35rem;
  }

  .command-label {
    font-size: 0.8rem;
    color: var(--fg-muted);
  }

  .command-input {
    width: 100%;
    box-sizing: border-box;
    padding: 0.4rem 0.55rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
  }
</style>

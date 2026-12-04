<script lang="ts">
  import { Settings } from 'lucide-svelte';
  import { get } from 'svelte/store';
  import { getWorkspace } from '../lib/fs/store';
  import { lspActiveLangs, lspLangVersions } from '../lib/lsp/prefs';
  import { LSP_LANGUAGES } from '../lib/lsp/registry';
  import { lspStatus, setProjectLanguageActive, setProjectLanguageVersion } from '../lib/lsp/session';
  import { phpVersionFromComposer } from '../lib/php/composer-version';
  import { ui } from '../lib/stores/app';
  import { currentProjectKey } from '../lib/stores/project-history';
  import Dialog from './Dialog.svelte';
  import SettingsSelect from './SettingsSelect.svelte';
  import { t } from '../lib/i18n';

  const PHP_VERSIONS = ['8.5.0', '8.4.0', '8.3.0', '8.2.0', '8.1.0', '8.0.0', '7.4.0'];

  /** Read once per mount: the project key is not a store, and this panel mounts with the settings tab. */
  const projectKey = currentProjectKey();

  let error = $state('');
  let pending = $state<string | null>(null);
  let editingPhp = $state(false);
  let draft = $state('');
  let composerVersion = $state<string | null>(null);
  let composerRequest = 0;

  /** Only languages connected globally can be activated for a project. */
  const connected = $derived(
    LSP_LANGUAGES.filter((lang) => {
      const conn = $ui.lsp?.[lang.id];
      return conn != null && conn.enabled && conn.checked;
    }),
  );

  const versionOptions = $derived.by(() => {
    const ids = ['', ...PHP_VERSIONS];
    if (draft && !ids.includes(draft)) ids.push(draft);
    if (composerVersion && !ids.includes(composerVersion)) ids.push(composerVersion);
    return ids.map((id) => ({ id, label: id || $t('settings.common.default') }));
  });

  async function toggle(id: string, on: boolean) {
    error = '';
    pending = id;
    try {
      await setProjectLanguageActive(id, on);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      pending = null;
    }
  }

  async function openPhp() {
    draft = get(lspLangVersions).php ?? '';
    composerVersion = null;
    editingPhp = true;
    const request = ++composerRequest;
    const fs = getWorkspace();
    if (!fs) return;
    try {
      if (!(await fs.exists('composer.json'))) return;
      const text = await fs.readFile('composer.json');
      if (request !== composerRequest) return;
      composerVersion = phpVersionFromComposer(text);
    } catch {
      if (request === composerRequest) composerVersion = null;
    }
  }

  async function closePhp() {
    if (!editingPhp) return;
    const version = draft;
    editingPhp = false;
    if (!projectKey) return;
    error = '';
    try {
      await setProjectLanguageVersion('php', version);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  function statusText(id: string): string {
    const st = $lspStatus[id];
    if (!st) return '';
    switch (st.state) {
      case 'ready':
        return $t('settings.lsp.status.ready');
      case 'starting':
        return $t('settings.lsp.status.starting');
      case 'error':
        return $t('settings.lsp.status.error', { message: st.message });
      case 'disabled':
        return st.message;
      default:
        return '';
    }
  }
</script>

<section class="project-lsp">
  <h3 class="project-lsp-title">{$t('settings.lsp.project.title')}</h3>

  {#if !projectKey}
    <p class="hint">{$t('settings.lsp.project.open')}</p>
  {:else if connected.length === 0}
    <p class="hint">{$t('settings.lsp.project.empty')}</p>
  {:else}
    <ul class="project-lsp-list">
      {#each connected as lang (lang.id)}
        <li class:with-settings={lang.id === 'php'}>
          <label class="check-row">
            <input
              type="checkbox"
              checked={$lspActiveLangs.includes(lang.id)}
              disabled={pending === lang.id}
              onchange={(e) => void toggle(lang.id, (e.currentTarget as HTMLInputElement).checked)}
            />
            <span class="lsp-name">
              <span class="check-label">{$t('settings.lsp.project.activate', { label: lang.label })}</span>
              <span class="hint">{lang.server}{statusText(lang.id) ? ` · ${statusText(lang.id)}` : ''}</span>
            </span>
          </label>
          {#if lang.id === 'php'}
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              aria-label={$t('settings.lsp.project.phpSettings')}
              title={$t('settings.lsp.project.phpVersion')}
              onclick={() => void openPhp()}
            >
              <Settings size={14} />
            </button>
          {/if}
        </li>
      {/each}
    </ul>
    <p class="hint">{$t('settings.lsp.project.lifecycle')}</p>
  {/if}

  {#if error}
    <p class="project-lsp-error">{error}</p>
  {/if}
</section>

{#if editingPhp}
  <Dialog open title="PHP" onClose={closePhp}>
    <SettingsSelect
      label={$t('settings.lsp.project.phpVersion')}
      inline
      hint={$t('settings.lsp.project.phpHint')}
      value={draft}
      options={versionOptions}
      onChange={(id) => (draft = id)}
    />
    {#if composerVersion}
      <button
        class="btn btn-ghost btn-sm composer-btn"
        type="button"
        disabled={draft === composerVersion}
        onclick={() => (draft = composerVersion ?? draft)}
      >
        {$t('settings.lsp.project.fromComposer', { version: composerVersion })}
      </button>
    {/if}
    <div class="dialog-actions">
      <button class="btn" type="button" onclick={() => void closePhp()}>{$t('settings.common.close')}</button>
    </div>
  </Dialog>
{/if}

<style>
  .project-lsp {
    margin-bottom: 0;
  }

  .project-lsp-title {
    margin: 0 0 0.5rem;
    font-size: 0.95rem;
  }

  .project-lsp-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .with-settings {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }

  .with-settings .check-row {
    display: flex;
    align-items: flex-start;
    gap: 0.6rem;
    margin: 0;
    cursor: pointer;
    min-width: 0;
  }

  .with-settings .lsp-name {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .with-settings .check-label {
    display: block;
    font-size: 0.9rem;
    font-weight: 500;
  }

  .with-settings .hint {
    font-size: 0.75rem;
    color: var(--fg-muted);
  }

  .project-lsp-error {
    color: var(--danger);
    font-size: 0.85rem;
  }

  .composer-btn {
    margin: 0.15rem 0 0.85rem;
  }

  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    margin-top: 1rem;
  }
</style>

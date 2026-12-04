<script lang="ts">
  import { Settings } from 'lucide-svelte';
  import { ui } from '../../lib/stores/app';
  import { LSP_LANGUAGES, type LspLanguage } from '../../lib/lsp/registry';
  import { defaultLspConnection, type LspConnection } from '../../lib/lsp/settings';
  import { restartLanguage } from '../../lib/lsp/session';
  import { isDesktop } from '../../lib/platform/detect';
  import LspServerDialog from './LspServerDialog.svelte';
  import { t } from '../../lib/i18n';

  const desktop = isDesktop();

  let editingLang = $state<LspLanguage | null>(null);

  function connectionOf(id: string): LspConnection {
    return $ui.lsp?.[id] ?? defaultLspConnection();
  }

  function describe(conn: LspConnection): string {
    if (!conn.checked) return $t('settings.lsp.notConfigured');
    if (conn.mode === 'custom') return conn.url;
    if (conn.mode === 'builtin') {
      return conn.version ? $t('settings.lsp.builtinVersion', { version: conn.version }) : $t('settings.lsp.builtin');
    }
    return $t('settings.lsp.fromPath', { path: conn.path });
  }

  function patchConnection(id: string, next: LspConnection) {
    ui.update((u) => ({ ...u, lsp: { ...(u.lsp ?? {}), [id]: next } }));
  }

  function setEnabled(lang: LspLanguage, on: boolean) {
    const conn = connectionOf(lang.id);
    // First enable: there is no server yet, so open the dialog instead of switching on nothing.
    if (on && !conn.checked) {
      editingLang = lang;
      return;
    }
    patchConnection(lang.id, { ...conn, enabled: on });
    void restartLanguage(lang.id).catch(() => undefined);
  }

</script>

<div class="lsp-section">
  <p class="hint lsp-intro">
    {$t('settings.lsp.intro')}
    {#if desktop}
      {$t('settings.lsp.intro.desktop')}
    {:else}
      {$t('settings.lsp.intro.web')}
    {/if}
  </p>

  <ul class="lsp-list">
    {#each LSP_LANGUAGES as lang (lang.id)}
      {@const conn = connectionOf(lang.id)}
      <li class="lsp-row-item">
        <label class="lsp-toggle">
          <input
            type="checkbox"
            checked={conn.enabled && conn.checked}
            onchange={(e) => setEnabled(lang, (e.currentTarget as HTMLInputElement).checked)}
          />
          <span class="lsp-name">
            <span class="check-label">{lang.label}</span>
            <span class="hint">{lang.server} · {describe(conn)}</span>
          </span>
        </label>
        <button
          class="btn btn-ghost btn-sm"
          type="button"
          aria-label={$t('settings.common.configureNamed', { name: lang.server })}
          title={$t('settings.lsp.configureServer')}
          onclick={() => (editingLang = lang)}
        >
          <Settings size={14} />
        </button>
      </li>
    {/each}
  </ul>
</div>

{#if editingLang}
  <LspServerDialog lang={editingLang} onClose={() => (editingLang = null)} />
{/if}

<style>
  .lsp-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .lsp-intro {
    margin: 0;
    line-height: 1.5;
  }

  .lsp-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .lsp-row-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.4rem 0.5rem;
    border-radius: 6px;
    border: 1px solid transparent;
  }

  .lsp-row-item:hover {
    border-color: var(--border);
  }

  .lsp-toggle {
    display: flex;
    align-items: flex-start;
    gap: 0.6rem;
    cursor: pointer;
    min-width: 0;
  }

  .lsp-toggle input {
    margin-top: 0.2rem;
    flex-shrink: 0;
  }

  .lsp-name {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .lsp-name .hint {
    font-size: 0.75rem;
    color: var(--fg-muted);
    word-break: break-all;
  }
</style>

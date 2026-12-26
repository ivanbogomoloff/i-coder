<script lang="ts">
  import { onMount } from 'svelte';
  import type { LlmModel } from '../../../lib/types';
  import { t } from '../../../lib/i18n';
  import {
    ensureCodexSession,
    loginCodex,
    pickCodexAuthFile,
    readCodexStatus,
    type CodexOAuthStatus,
  } from '../../../lib/llm/codex-oauth';
  import './provider-form.css';

  let { model = $bindable() }: { model: LlmModel } = $props();

  let status = $state<CodexOAuthStatus | null>(null);
  let busy = $state(false);
  let error = $state('');

  function sessionLabel(current: CodexOAuthStatus): string {
    if (!current.npxAvailable) return 'settings.models.codex.status.npxMissing';
    if (current.session === 'missing') return 'settings.models.codex.status.missing';
    if (current.session === 'empty') return 'settings.models.codex.status.empty';
    if (current.session === 'expired') return 'settings.models.codex.status.expired';
    return 'settings.models.codex.status.live';
  }

  async function refresh() {
    busy = true;
    error = '';
    try {
      status = await readCodexStatus(model);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function browse() {
    const picked = await pickCodexAuthFile();
    if (!picked) return;
    model = { ...model, oauthFile: picked };
    await refresh();
  }

  async function login() {
    busy = true;
    error = '';
    try {
      await loginCodex(model);
      status = await readCodexStatus(model);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function startProxy() {
    busy = true;
    error = '';
    try {
      await ensureCodexSession(model);
      status = await readCodexStatus(model);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    void refresh();
  });
</script>

<div class="field">
  <label for="codex-oauth-file">{$t('settings.models.codex.oauthFile')}</label>
  <div class="mid-row">
    <input
      id="codex-oauth-file"
      class="mono-input"
      value={model.oauthFile ?? ''}
      placeholder={$t('settings.models.codex.oauthFile.placeholder')}
      spellcheck="false"
      autocorrect="off"
      autocapitalize="off"
      autocomplete="off"
      writingsuggestions="false"
      oninput={(e) => {
        model = { ...model, oauthFile: (e.currentTarget as HTMLInputElement).value };
      }}
    />
    <button class="btn btn-ghost btn-sm" type="button" disabled={busy} onclick={() => void browse()}>
      {$t('settings.models.codex.browse')}
    </button>
  </div>
  <p class="hint">{$t('settings.models.codex.oauthFile.hint')}</p>
</div>

<div class="field">
  <span class="field-label">{$t('settings.models.codex.status')}</span>
  <p class="hint">
    {#if busy && !status}
      {$t('settings.models.codex.status.checking')}
    {:else if status}
      {$t(sessionLabel(status))}
      {status.proxyReady
        ? $t('settings.models.codex.status.proxyReady')
        : $t('settings.models.codex.status.proxyDown')}
    {/if}
  </p>
  {#if error}
    <p class="hint" role="alert">{error}</p>
  {/if}
  <div class="mid-row">
    <button class="btn btn-ghost btn-sm" type="button" disabled={busy} onclick={() => void refresh()}>
      {$t('settings.models.codex.refresh')}
    </button>
    <button class="btn btn-ghost btn-sm" type="button" disabled={busy} onclick={() => void login()}>
      {$t('settings.models.codex.login')}
    </button>
    <button class="btn btn-sm" type="button" disabled={busy} onclick={() => void startProxy()}>
      {$t('settings.models.codex.start')}
    </button>
  </div>
</div>

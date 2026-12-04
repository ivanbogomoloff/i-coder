<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import Dialog from '../Dialog.svelte';
  import SettingsSelect from '../SettingsSelect.svelte';
  import { ui } from '../../lib/stores/app';
  import { isDesktop } from '../../lib/platform/detect';
  import { RUNTIME_KEYS, type LspLanguage } from '../../lib/lsp/registry';
  import {
    defaultLspConnection,
    validateCustomUrl,
    type LspConnection,
    type LspMode,
  } from '../../lib/lsp/settings';
  import { checkCustomServer } from '../../lib/lsp/check';
  import { fetchLspManifest, type LspManifestEntry } from '../../lib/lsp/manifest';
  import {
    lspDetect,
    lspInstall,
    lspInstallCancel,
    lspListenInstallProgress,
    lspPickBinary,
    lspPlatform,
    lspProbe,
    lspRegistryGet,
    lspUninstall,
    type LspCandidate,
    type LspRegistryEntry,
  } from '../../lib/lsp/tauri';
  import { restartLanguage } from '../../lib/lsp/session';
  import { t, tr } from '../../lib/i18n';

  const URL_ERROR_KEYS: Record<string, string> = {
    'Укажите адрес сервера': 'settings.lsp.url.required',
    'Некорректный адрес': 'settings.lsp.url.invalid',
    'Нужен адрес ws:// или wss://': 'settings.lsp.url.needWs',
    'Нужен адрес wss:// (или ws:// для localhost)': 'settings.lsp.url.needWss',
  };

  let { lang, onClose }: { lang: LspLanguage; onClose: () => void } = $props();

  // The dialog is mounted per language, so these are fixed for its lifetime.
  const current: LspConnection = untrack(() => get(ui).lsp?.[lang.id] ?? defaultLspConnection());
  const desktop = isDesktop();
  const runtimeKey = untrack(() => RUNTIME_KEYS[lang.runtime]);

  const modeOptions = $derived(
    desktop
      ? [
          { id: 'custom' as LspMode, label: $t('settings.lsp.mode.custom') },
          { id: 'builtin' as LspMode, label: $t('settings.lsp.mode.builtin') },
          { id: 'path' as LspMode, label: $t('settings.lsp.mode.path') },
        ]
      : [{ id: 'custom' as LspMode, label: $t('settings.lsp.mode.custom') }],
  );

  let mode = $state<LspMode>(desktop ? current.mode : 'custom');
  let url = $state(current.mode === 'custom' ? current.url : '');

  /** Last successful self-check. Save stays disabled until the current selection matches it. */
  let verified = $state<{ mode: LspMode; target: string; version: string } | null>(null);
  let checkStatus = $state('');
  let checkIsError = $state(false);
  let checking = $state(false);
  let error = $state('');

  let platform = $state('');
  let manifest = $state<LspManifestEntry[]>([]);
  let manifestError = $state('');
  let installed = $state<LspRegistryEntry | null>(null);
  let runtimeInstalled = $state<LspRegistryEntry | null>(null);
  let candidates = $state<LspCandidate[]>([]);
  let pickedPath = $state(current.mode === 'path' ? current.path : '');
  let busy = $state('');
  let progress = $state<{ key: string; received: number; total: number } | null>(null);

  const entry = $derived(manifest.find((e) => e.key === lang.id) ?? null);
  const runtimeEntry = $derived(runtimeKey ? (manifest.find((e) => e.key === runtimeKey) ?? null) : null);
  const runtimeReady = $derived(!runtimeKey || runtimeInstalled != null);

  const isVerified = $derived.by(() => {
    if (!verified || verified.mode !== mode) return false;
    if (mode === 'custom') return verified.target === url.trim();
    if (mode === 'builtin') return verified.target === (installed?.path ?? '');
    return verified.target === pickedPath;
  });

  let unlistenProgress: (() => void) | null = null;

  onMount(() => {
    if (!desktop) return;
    void loadDesktopState();
    void lspListenInstallProgress((event) => {
      progress = event;
    }).then((un) => {
      unlistenProgress = un;
    });
  });

  onDestroy(() => {
    unlistenProgress?.();
    if (busy) void lspInstallCancel(busy).catch(() => undefined);
  });

  function messageOf(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  function formatBytes(n: number): string {
    if (!n) return '';
    if (n < 1024 * 1024) return $t('settings.lsp.bytes.kb', { n: Math.round(n / 1024) });
    return $t('settings.lsp.bytes.mb', { n: (n / (1024 * 1024)).toFixed(1) });
  }

  function setCheck(message: string, isError = false) {
    checkStatus = message;
    checkIsError = isError;
  }

  function failUrl(message: string) {
    const key = URL_ERROR_KEYS[message];
    setCheck(key ? tr(key) : message, true);
  }

  async function refreshRegistry() {
    installed = await lspRegistryGet(lang.id);
    runtimeInstalled = runtimeKey ? await lspRegistryGet(runtimeKey) : null;
  }

  async function loadDesktopState() {
    try {
      platform = await lspPlatform();
    } catch (err) {
      error = messageOf(err);
      return;
    }
    try {
      await refreshRegistry();
    } catch (err) {
      error = messageOf(err);
    }
    try {
      candidates = await lspDetect(lang.id);
      if (!pickedPath && candidates[0]) pickedPath = candidates[0].path;
    } catch {
      candidates = [];
    }
    try {
      manifest = await fetchLspManifest(platform);
    } catch (err) {
      manifestError = messageOf(err);
    }
  }

  async function runCustomCheck() {
    const invalid = validateCustomUrl(url, desktop);
    if (invalid) {
      failUrl(invalid);
      verified = null;
      return;
    }
    checking = true;
    setCheck(tr('settings.common.checkingNow'));
    const target = url.trim();
    const result = await checkCustomServer(target);
    checking = false;
    if (result.ok) {
      verified = { mode: 'custom', target, version: result.version };
      const version = result.version ? ` ${result.version}` : '';
      setCheck(tr('settings.lsp.responded', { name: result.serverName, version }));
    } else {
      verified = null;
      setCheck(tr('settings.lsp.checkError', { message: result.error }), true);
    }
  }

  async function runProbe(key: string, path: string, targetMode: LspMode) {
    busy = 'probe';
    error = '';
    try {
      const res = await lspProbe(key, path);
      if (res.ok) {
        verified = { mode: targetMode, target: path, version: res.version };
        const version = res.version ? `: ${res.version}` : '';
        setCheck(tr('settings.lsp.probeOk', { version }));
        await refreshRegistry();
      } else {
        verified = null;
        setCheck(tr('settings.lsp.checkError', { message: res.error }), true);
      }
    } catch (err) {
      verified = null;
      setCheck(tr('settings.lsp.checkError', { message: messageOf(err) }), true);
    } finally {
      busy = '';
    }
  }

  async function installArtifact(artifact: LspManifestEntry) {
    busy = artifact.key;
    error = '';
    progress = { key: artifact.key, received: 0, total: artifact.size };
    try {
      await lspInstall(artifact);
      await refreshRegistry();
      verified = null;
      setCheck('');
    } catch (err) {
      error = messageOf(err);
    } finally {
      busy = '';
      progress = null;
    }
  }

  async function uninstall(key: string = lang.id) {
    error = '';
    try {
      await lspUninstall(key);
      verified = null;
      await refreshRegistry();
    } catch (err) {
      error = messageOf(err);
    }
  }

  async function pickRuntime() {
    if (!runtimeKey) return;
    error = '';
    try {
      const path = await lspPickBinary(runtimeKey);
      if (path) await runProbe(runtimeKey, path, 'builtin');
      await refreshRegistry();
    } catch (err) {
      error = messageOf(err);
    }
  }

  async function pickServer() {
    error = '';
    try {
      const path = await lspPickBinary(lang.id);
      if (path) {
        pickedPath = path;
        verified = null;
        setCheck('');
      }
    } catch (err) {
      error = messageOf(err);
    }
  }

  function save() {
    if (!isVerified) return;
    const next: LspConnection = {
      enabled: true,
      mode,
      url: mode === 'custom' ? url.trim() : '',
      path: mode === 'builtin' ? (installed?.path ?? '') : mode === 'path' ? pickedPath : '',
      version: verified?.version ?? '',
      checked: true,
    };
    ui.update((u) => ({ ...u, lsp: { ...(u.lsp ?? {}), [lang.id]: next } }));
    void restartLanguage(lang.id).catch(() => undefined);
    onClose();
  }
</script>

<Dialog open={true} title={`${lang.label}: ${lang.server}`} wide onClose={onClose}>
  <div class="lsp-dialog">
    {#if desktop}
      <SettingsSelect
        label={$t('settings.lsp.source')}
        inline
        value={mode}
        options={modeOptions}
        onChange={(id: LspMode) => {
          mode = id;
          verified = null;
          setCheck('');
        }}
      />
    {:else}
      <!-- В вебе доступен только свой адрес: одиночный селектор выглядел как заблокированный. -->
      <div class="lsp-static">
        <span class="lsp-label">{$t('settings.lsp.source')}</span>
        <span class="lsp-value">{$t('settings.lsp.mode.custom')}</span>
        <span class="hint">{$t('settings.lsp.webOnly')}</span>
      </div>
    {/if}

    {#if mode === 'custom'}
      <label class="field">
        <span>{$t('settings.lsp.address')}</span>
        <input
          type="text"
          placeholder="wss://lsp.example.com/{lang.id}"
          bind:value={url}
          spellcheck="false"
          autocorrect="off"
          autocapitalize="off"
          autocomplete="off"
          writingsuggestions="false"
          oninput={() => {
            verified = null;
            setCheck('');
          }}
        />
        <span class="hint">{$t('settings.lsp.address.hint')}</span>
      </label>
      <div class="lsp-row">
        <button class="btn btn-ghost" type="button" disabled={checking || !url.trim()} onclick={() => void runCustomCheck()}>
          {checking ? $t('settings.common.checking') : $t('settings.common.check')}
        </button>
      </div>
    {:else if mode === 'builtin'}
      {#if !desktop}
        <p class="lsp-note">{$t('settings.lsp.builtinDesktopOnly')}</p>
      {:else if !installed && manifestError}
        <p class="lsp-note lsp-error">{manifestError}</p>
      {:else if !installed && !entry}
        <p class="lsp-note">{$t('settings.lsp.notPublished')}</p>
      {:else}
        {#if manifestError}
          <p class="hint">{$t('settings.lsp.catalogUnavailable')}</p>
        {:else if entry}
          <p class="hint">
            {$t('settings.lsp.willDownload', { server: lang.server, version: entry.version })}
            <a href={entry.sourceUrl} target="_blank" rel="noopener noreferrer">{entry.sourceUrl}</a>.
            {$t('settings.lsp.license', { license: entry.license || $t('settings.lsp.licenseMissing') })}
          </p>
        {/if}

        {#if runtimeKey}
          <div class="lsp-block">
            <span class="lsp-label">{$t('settings.lsp.runtime', { name: lang.runtime === 'node' ? 'Node.js' : 'Java' })}</span>
            {#if runtimeInstalled}
              <span class="lsp-value">{$t('settings.lsp.ready', { path: runtimeInstalled.path })}</span>
              <div class="lsp-row">
                <button
                  class="btn btn-danger"
                  type="button"
                  disabled={busy !== ''}
                  onclick={() => runtimeKey && void uninstall(runtimeKey)}
                >
                  {$t('settings.lsp.deleteFromDisk')}
                </button>
              </div>
            {:else}
              <span class="lsp-value lsp-error">{$t('settings.lsp.runtimeMissing')}</span>
              <div class="lsp-row">
                {#if runtimeEntry}
                  <button
                    class="btn btn-ghost"
                    type="button"
                    disabled={busy !== ''}
                    onclick={() => runtimeEntry && void installArtifact(runtimeEntry)}
                  >
                    {$t('settings.lsp.downloadRuntime')}{runtimeEntry.size ? ` (${formatBytes(runtimeEntry.size)})` : ''}
                  </button>
                {/if}
                <button class="btn btn-ghost" type="button" disabled={busy !== ''} onclick={() => void pickRuntime()}>
                  {$t('settings.common.chooseFile')}
                </button>
              </div>
            {/if}
          </div>
        {/if}

        <div class="lsp-block">
          <span class="lsp-label">{$t('settings.lsp.server')}</span>
          {#if installed}
            <span class="lsp-value">{$t('settings.lsp.installed', { path: installed.path })}{installed.version ? ` (${installed.version})` : ''}</span>
          {:else}
            <span class="lsp-value">{$t('settings.lsp.notDownloaded')}</span>
          {/if}
          <div class="lsp-row">
            {#if !installed}
              <button
                class="btn"
                type="button"
                disabled={busy !== '' || !runtimeReady}
                onclick={() => entry && void installArtifact(entry)}
              >
                {$t('settings.lsp.download')}{entry?.size ? ` (${formatBytes(entry.size)})` : ''}
              </button>
            {:else}
              <button class="btn btn-ghost" type="button" disabled={busy !== ''} onclick={() => void runProbe(lang.id, installed?.path ?? '', 'builtin')}>
                {$t('settings.common.check')}
              </button>
              <button class="btn btn-danger" type="button" disabled={busy !== ''} onclick={() => void uninstall()}>
                {$t('settings.lsp.deleteFromDisk')}
              </button>
            {/if}
            {#if busy}
              <button class="btn btn-ghost" type="button" onclick={() => void lspInstallCancel(busy)}>{$t('settings.common.cancelAction')}</button>
            {/if}
          </div>
          {#if progress && busy}
            <span class="hint">
              {$t('settings.lsp.downloadProgress', { received: formatBytes(progress.received) })}{progress.total ? $t('settings.lsp.downloadOf', { total: formatBytes(progress.total) }) : ''}
            </span>
          {/if}
        </div>
      {/if}
    {:else}
      <div class="lsp-block">
        <span class="lsp-label">{$t('settings.lsp.foundOnPath')}</span>
        {#if candidates.length === 0}
          <span class="lsp-value lsp-error">
            {$t('settings.lsp.notOnPath', { server: lang.server })}
          </span>
        {:else}
          {#each candidates as candidate (candidate.path)}
            <label class="check-row">
              <input
                type="radio"
                name="lsp-candidate"
                checked={pickedPath === candidate.path}
                onchange={() => {
                  pickedPath = candidate.path;
                  verified = null;
                }}
              />
              <span>
                <span class="check-label">{candidate.path}</span>
                {#if candidate.version}<span class="hint">{$t('settings.lsp.version', { version: candidate.version })}</span>{/if}
              </span>
            </label>
          {/each}
        {/if}
      </div>

      <div class="lsp-block">
        <span class="lsp-label">{$t('settings.lsp.binaryPath')}</span>
        <span class="lsp-value">{pickedPath || $t('settings.lsp.notSelected')}</span>
        <div class="lsp-row">
          <button class="btn btn-ghost" type="button" disabled={busy !== ''} onclick={() => void pickServer()}>
            {$t('settings.common.chooseFile')}
          </button>
          <button
            class="btn btn-ghost"
            type="button"
            disabled={busy !== '' || !pickedPath}
            onclick={() => void runProbe(lang.id, pickedPath, 'path')}
          >
            {$t('settings.common.check')}
          </button>
        </div>
      </div>
    {/if}

    {#if checkStatus}
      <p class="lsp-note" class:lsp-error={checkIsError}>{checkStatus}</p>
    {/if}
    {#if error}
      <p class="lsp-note lsp-error">{error}</p>
    {/if}

    <div class="dialog-actions">
      <button class="btn btn-ghost" type="button" onclick={onClose}>{$t('settings.common.cancel')}</button>
      <button class="btn" type="button" disabled={!isVerified} onclick={save}>{$t('settings.common.save')}</button>
    </div>
  </div>
</Dialog>

<style>
  .lsp-dialog {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .lsp-block {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    padding: 0.6rem 0.75rem;
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .lsp-label {
    font-size: 0.8rem;
    color: var(--fg-muted);
  }

  .lsp-value {
    font-size: 0.85rem;
    word-break: break-all;
  }

  .lsp-static {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .lsp-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .lsp-note {
    margin: 0;
    font-size: 0.85rem;
    line-height: 1.45;
    color: var(--fg-muted);
  }

  .lsp-error {
    color: var(--danger);
  }
</style>

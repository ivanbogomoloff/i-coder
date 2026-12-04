<script lang="ts">
  import Dialog from './Dialog.svelte';
  import { httpFetch } from '../lib/platform/http';
  import { t } from '../lib/i18n';

  let {
    open = false,
    title,
    convert,
    placeholder = '{}',
    onClose,
    onImport,
  }: {
    open?: boolean;
    title: string;
    convert: (spec: unknown) => string;
    placeholder?: string;
    onClose: () => void;
    onImport: (httpText: string) => void;
  } = $props();

  let source = $state<'url' | 'json'>('json');
  let url = $state('');
  let jsonText = $state('');
  let error = $state('');
  let busy = $state(false);

  $effect(() => {
    if (!open) return;
    source = 'json';
    url = '';
    jsonText = '';
    error = '';
    busy = false;
  });

  const canImport = $derived(
    !busy && (source === 'url' ? url.trim().length > 0 : jsonText.trim().length > 0),
  );

  async function submit() {
    if (!canImport || busy) return;
    error = '';
    busy = true;
    try {
      let raw = '';
      if (source === 'url') {
        const target = url.trim();
        const res = await httpFetch(target);
        if (!res.ok) throw new Error($t('modules.http.loadSpecStatus', { status: res.status }));
        raw = await res.text();
      } else {
        raw = jsonText.trim();
      }
      let spec: unknown;
      try {
        spec = JSON.parse(raw);
      } catch {
        throw new Error($t('modules.http.expectedJson'));
      }
      onImport(convert(spec));
    } catch (e) {
      error =
        e instanceof TypeError
          ? $t('modules.http.loadSpec')
          : e instanceof Error
            ? e.message
            : $t('modules.http.importFailed');
    } finally {
      busy = false;
    }
  }
</script>

<Dialog {open} {title} openFocus={source === 'json' ? '#swagger-import-json' : '#swagger-import-url'} onClose={onClose}>
  <form
    class="form"
    onsubmit={(e) => {
      e.preventDefault();
      void submit();
    }}
  >
    <label class="field">
      <span>{$t('modules.http.source')}</span>
      <select bind:value={source} disabled={busy}>
        <option value="url">{$t('modules.http.sourceUrl')}</option>
        <option value="json">{$t('modules.http.sourceJson')}</option>
      </select>
    </label>

    {#if source === 'url'}
      <label class="field">
        <span>{$t('modules.http.specUrl')}</span>
        <input
          id="swagger-import-url"
          type="url"
          bind:value={url}
          placeholder="https://example.com/openapi.json"
          spellcheck="false"
          autocorrect="off"
          autocapitalize="off"
          autocomplete="off"
          writingsuggestions="false"
          disabled={busy}
        />
      </label>
    {:else}
      <label class="field">
        <span>{$t('modules.http.sourceJson')}</span>
        <textarea
          id="swagger-import-json"
          bind:value={jsonText}
          {placeholder}
          spellcheck="false"
          disabled={busy}
        ></textarea>
      </label>
    {/if}

    {#if error}
      <p class="error" role="alert">{error}</p>
    {/if}

    <div class="dialog-actions">
      <button class="btn btn-ghost" type="button" disabled={busy} onclick={onClose}>{$t('modules.common.cancel')}</button>
      <button class="btn" type="submit" disabled={!canImport}>{$t(busy ? 'modules.http.importing' : 'modules.http.import')}</button>
    </div>
  </form>
</Dialog>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-width: min(32rem, 80vw);
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .field input,
  .field select,
  .field textarea {
    font: inherit;
    padding: 0.4rem 0.55rem;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
  }

  .field textarea {
    min-height: 12rem;
    resize: vertical;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.85rem;
    line-height: 1.45;
  }

  .error {
    margin: 0;
    color: var(--danger);
    font-size: 0.85rem;
  }
</style>

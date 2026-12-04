<script lang="ts">
  import { Plus } from 'lucide-svelte';
  import { providerSupportsExtras, type LlmModel } from '../../../lib/types';
  import {
    mapToRows,
    rowsToHeaderMap,
    rowsToPayloadMap,
    type KvRow,
  } from '../../../lib/llm/extra';
  import { t } from '../../../lib/i18n';
  import './provider-form.css';

  let { model = $bindable() }: { model: LlmModel } = $props();

  let headerRows = $state<KvRow[]>(mapToRows(model.headers));
  let payloadRows = $state<KvRow[]>(mapToRows(model.payload));

  $effect(() => {
    if (!model || !providerSupportsExtras(model.provider)) return;
    const headers = rowsToHeaderMap(headerRows);
    const payload = rowsToPayloadMap(payloadRows);
    const nextHeaders = Object.keys(headers).length ? headers : undefined;
    const nextPayload = Object.keys(payload).length ? payload : undefined;
    if (
      JSON.stringify(model.headers) === JSON.stringify(nextHeaders) &&
      JSON.stringify(model.payload) === JSON.stringify(nextPayload)
    ) {
      return;
    }
    model = {
      ...model,
      headers: nextHeaders,
      payload: nextPayload,
    };
  });
</script>

<div class="field">
  <div class="kv-head">
    <strong>{$t('settings.models.extras.headers')}</strong>
    <button type="button" class="btn btn-ghost btn-sm" onclick={() => (headerRows = [...headerRows, { key: '', value: '' }])}>
      <Plus size={14} />
      {$t('settings.models.extras.addHeader')}
    </button>
  </div>
  {#if headerRows.length === 0}
    <p class="hint kv-empty">{$t('settings.models.extras.noHeaders')}</p>
  {/if}
  {#each headerRows as row, i}
    <div class="kv-row">
      <input
        bind:value={row.key}
        placeholder="header"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        autocomplete="off"
        writingsuggestions="false"
      />
      <input
        bind:value={row.value}
        placeholder="value"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        autocomplete="off"
        writingsuggestions="false"
      />
      <button
        type="button"
        class="btn btn-danger btn-sm"
        aria-label={$t('settings.models.extras.removeHeader')}
        onclick={() => (headerRows = headerRows.filter((_, j) => j !== i))}
      >
        ✕
      </button>
    </div>
  {/each}
  <p class="hint">{$t('settings.models.extras.headersHint')}</p>
</div>

<div class="field">
  <div class="kv-head">
    <strong>Payload</strong>
    <button type="button" class="btn btn-ghost btn-sm" onclick={() => (payloadRows = [...payloadRows, { key: '', value: '' }])}>
      <Plus size={14} />
      {$t('settings.models.extras.addPayload')}
    </button>
  </div>
  {#if payloadRows.length === 0}
    <p class="hint kv-empty">{$t('settings.models.extras.noPayload')}</p>
  {/if}
  {#each payloadRows as row, i}
    <div class="kv-row">
      <input
        bind:value={row.key}
        placeholder="key"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        autocomplete="off"
        writingsuggestions="false"
      />
      <input
        bind:value={row.value}
        placeholder="value"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        autocomplete="off"
        writingsuggestions="false"
      />
      <button
        type="button"
        class="btn btn-danger btn-sm"
        aria-label={$t('settings.models.extras.removePayload')}
        onclick={() => (payloadRows = payloadRows.filter((_, j) => j !== i))}
      >
        ✕
      </button>
    </div>
  {/each}
  <p class="hint">
    {$t('settings.models.extras.payload.before')}<code>model</code>, <code>messages</code>,
    <code>stream</code>, <code>contents</code>{$t('settings.models.extras.payload.after')}
  </p>
</div>

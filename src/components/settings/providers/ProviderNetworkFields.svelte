<script lang="ts">
  import type { LlmModel } from '../../../lib/types';
  import { providerSupportsExtras } from '../../../lib/types';
  import { isDesktop } from '../../../lib/platform/detect';
  import CustomConnectionWarning from '../../CustomConnectionWarning.svelte';
  import CustomExtrasFields from './CustomExtrasFields.svelte';
  import LocalServerGuide from './LocalServerGuide.svelte';
  import { t } from '../../../lib/i18n';
  import { providerFormMeta } from './provider-meta';
  import './provider-form.css';

  let { model = $bindable() }: { model: LlmModel } = $props();

  const meta = $derived(providerFormMeta(model.provider));
  const extras = $derived(providerSupportsExtras(model.provider));

  function setPace(
    key: 'requestPauseSeconds' | 'retryAttempts' | 'retryBackoffSeconds',
    raw: string,
    max: number,
  ) {
    const parsed = Number(raw);
    const value = raw.trim() === '' || !Number.isFinite(parsed) ? 0 : Math.min(max, Math.max(0, Math.floor(parsed)));
    model = { ...model, [key]: value };
  }
</script>

<div class="field">
  <label for="proxy" class="label-with-warn">
    <span>{$t('settings.models.proxy.url')}</span>
    <CustomConnectionWarning />
  </label>
  <input
    id="proxy"
    class="mono-input"
    bind:value={model.proxyUrl}
    placeholder={$t('settings.models.proxy.placeholder')}
    spellcheck="false"
    autocorrect="off"
    autocapitalize="off"
    autocomplete="off"
    writingsuggestions="false"
  />
  <p class="hint">
    {#if isDesktop()}
      {$t('settings.models.proxy.desktop')}
    {:else}
      {$t('settings.models.proxy.web.before')}<a
        href="https://gitflic.ru/project/ivanbogomoloff/ai-provider-proxy"
        target="_blank"
        rel="noopener noreferrer"
      >ai-provider-proxy</a>{$t('settings.models.proxy.web.after')}
    {/if}
  </p>
</div>

<section class="form-section">
  <h3 class="form-section-title">{$t('settings.models.pace.title')}</h3>
  <div class="agent-row">
    <label class="field">
      <span class="field-label">{$t('settings.models.pace.pause')}</span>
      <input
        type="number"
        min="0"
        max="300"
        step="1"
        value={model.requestPauseSeconds ?? 0}
        oninput={(e) => setPace('requestPauseSeconds', (e.currentTarget as HTMLInputElement).value, 300)}
      />
    </label>
    <label class="field">
      <span class="field-label">{$t('settings.models.pace.attempts')}</span>
      <input
        type="number"
        min="0"
        max="10"
        step="1"
        value={model.retryAttempts ?? 0}
        oninput={(e) => setPace('retryAttempts', (e.currentTarget as HTMLInputElement).value, 10)}
      />
    </label>
    <label class="field">
      <span class="field-label">{$t('settings.models.pace.backoff')}</span>
      <input
        type="number"
        min="0"
        max="300"
        step="1"
        value={model.retryBackoffSeconds ?? 0}
        oninput={(e) => setPace('retryBackoffSeconds', (e.currentTarget as HTMLInputElement).value, 300)}
      />
    </label>
  </div>
  <p class="hint">
    {$t('settings.models.pace.hint')}
  </p>
</section>

{#if extras}
  {#key model.provider}
    <CustomExtrasFields bind:model />
  {/key}
{/if}

{#if meta.localGuide}
  <LocalServerGuide kind={meta.localGuide} />
{/if}

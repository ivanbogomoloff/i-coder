<script lang="ts">
  import { Eye, EyeOff } from 'lucide-svelte';
  import { normalizeReplyLanguage, type LlmModel, type ReplyLanguage } from '../../../lib/types';
  import type { ProviderModelInfo } from '../../../lib/llm/client';
  import { isDesktop } from '../../../lib/platform/detect';
  import CustomConnectionWarning from '../../CustomConnectionWarning.svelte';
  import SettingsSelect from '../../SettingsSelect.svelte';
  import ModelCatalogField from './ModelCatalogField.svelte';
  import { t } from '../../../lib/i18n';
  import { providerFormMeta } from './provider-meta';
  import CodexAuthFields from './CodexAuthFields.svelte';
  import './provider-form.css';

  let {
    model = $bindable(),
    catalog,
    catalogOpen = $bindable(false),
    catalogFilter = $bindable(''),
    filteredCatalog,
    loadingModels = false,
    testing = false,
    onModelIdInput,
    onApplyCatalogPick,
    onLoadModels,
    onOpenNetwork,
  }: {
    model: LlmModel;
    catalog: ProviderModelInfo[];
    catalogOpen?: boolean;
    catalogFilter?: string;
    filteredCatalog: ProviderModelInfo[];
    loadingModels?: boolean;
    testing?: boolean;
    onModelIdInput: (value: string) => void;
    onApplyCatalogPick: (modelId: string) => void;
    onLoadModels: () => void;
    onOpenNetwork: () => void;
  } = $props();

  const meta = $derived(providerFormMeta(model.provider));
  let showKey = $state(false);
</script>

<div class="field">
  <label for="base" class="label-with-warn">
    <span>Base URL</span>
    <CustomConnectionWarning />
  </label>
  <input
    id="base"
    class="mono-input"
    bind:value={model.baseURL}
    placeholder={meta.baseUrlPlaceholder}
    spellcheck="false"
    autocorrect="off"
    autocapitalize="off"
    autocomplete="off"
    writingsuggestions="false"
  />
  <p class="hint">{$t(meta.baseUrlHint)}</p>
</div>

{#if model.provider === 'codex' && isDesktop()}
  <CodexAuthFields bind:model />
{/if}

<div class="field">
  <label for="key">{$t('settings.models.apiKey')}</label>
  <div class="secret-row">
    <input
      id="key"
      class="mono-input"
      type={showKey ? 'text' : 'password'}
      bind:value={model.apiKey}
      autocomplete="off"
      spellcheck="false"
      autocorrect="off"
      autocapitalize="off"
      writingsuggestions="false"
    />
    <button
      type="button"
      class="secret-toggle"
      aria-label={showKey ? $t('settings.models.apiKey.hide') : $t('settings.models.apiKey.show')}
      aria-pressed={showKey}
      onclick={() => (showKey = !showKey)}
    >
      {#if showKey}
        <EyeOff size={16} />
      {:else}
        <Eye size={16} />
      {/if}
    </button>
  </div>
  <p class="hint">
    {#each meta.apiKeyHint as part, i (i)}
      {#if part.code}<code>{part.text}</code>{:else}{$t(part.text)}{/if}
    {/each}
  </p>
</div>

<ModelCatalogField
  modelId={model.modelId}
  placeholder={meta.modelPlaceholder}
  {catalog}
  bind:catalogOpen
  bind:catalogFilter
  {filteredCatalog}
  {loadingModels}
  {testing}
  {onModelIdInput}
  {onApplyCatalogPick}
  {onLoadModels}
/>

<SettingsSelect
  label={$t('settings.models.replyLanguage')}
  value={normalizeReplyLanguage(model.replyLanguage)}
  options={[
    { id: 'ru', label: $t('settings.models.replyLanguage.ru') },
    { id: 'en', label: $t('settings.models.replyLanguage.en') },
  ]}
  hint={$t('settings.models.replyLanguage.hint')}
  inline
  onChange={(id: ReplyLanguage) => {
    model = { ...model, replyLanguage: id };
  }}
/>

{#if meta.localGuide && !isDesktop()}
  <p class="hint">
    {$t('settings.models.local.blocked')}
    <button type="button" class="link-btn" onclick={onOpenNetwork}>{$t('settings.models.local.how')}</button>
  </p>
{/if}

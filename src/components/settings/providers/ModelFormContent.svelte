<script lang="ts">
  import { createSelect, melt } from '@melt-ui/svelte';
  import { Check, ChevronDown } from 'lucide-svelte';
  import type { ProviderModelInfo } from '../../../lib/llm/client';
  import { PROVIDERS, type LlmModel, type ProviderId } from '../../../lib/types';
  import { t } from '../../../lib/i18n';
  import { ignoreSelectTypeaheadWhenClosed } from '../../../lib/ui/select-keys';
  import ProviderCapabilitiesFields from './ProviderCapabilitiesFields.svelte';
  import ProviderConnectionFields from './ProviderConnectionFields.svelte';
  import ProviderNetworkFields from './ProviderNetworkFields.svelte';
  import ProviderSecurityFields from './ProviderSecurityFields.svelte';
  import {
    MODEL_FORM_TABS,
    modelFormTabBadge,
    type ModelFormTab,
  } from './provider-meta';
  import './provider-form.css';

  type ProviderOption = { value: ProviderId; label: string };

  let {
    model = $bindable(),
    tab = $bindable('main' as ModelFormTab),
    providerOptions,
    catalog,
    catalogOpen = $bindable(false),
    catalogFilter = $bindable(''),
    filteredCatalog,
    loadingModels = false,
    testing = false,
    status = '',
    statusIsError = false,
    onProviderChange,
    onModelIdInput,
    onApplyCatalogPick,
    onLoadModels,
    onSetLimit,
    onTest,
    onSave,
    onCancel,
  }: {
    model: LlmModel;
    tab?: ModelFormTab;
    providerOptions: ProviderOption[];
    catalog: ProviderModelInfo[];
    catalogOpen?: boolean;
    catalogFilter?: string;
    filteredCatalog: ProviderModelInfo[];
    loadingModels?: boolean;
    testing?: boolean;
    status?: string;
    statusIsError?: boolean;
    onProviderChange: (provider: ProviderId) => void;
    onModelIdInput: (value: string) => void;
    onApplyCatalogPick: (modelId: string) => void;
    onLoadModels: () => void;
    onSetLimit: (
      key: 'agentStepLimit' | 'nudgeLimit',
      raw: string,
      min: number,
      max: number,
      fallback: number,
    ) => void;
    onTest: () => void;
    onSave: () => void;
    onCancel: () => void;
  } = $props();

  const {
    elements: {
      trigger: providerTrigger,
      menu: providerMenu,
      option: providerOption,
      label: providerLabel,
    },
    states: {
      open: providerOpen,
      selected: providerSelected,
      selectedLabel: providerSelectedLabel,
    },
    helpers: { isSelected: providerIsSelected },
  } = createSelect<ProviderId>({
    forceVisible: true,
    portal: null,
    preventScroll: false,
    positioning: { placement: 'bottom', sameWidth: true },
    onSelectedChange: ({ curr, next }) => {
      if (next?.value && next.value !== curr?.value && model.provider !== next.value) {
        onProviderChange(next.value);
      }
      return next;
    },
  });

  $effect(() => {
    const value = model.provider;
    const label = PROVIDERS[value].label;
    const current = providerSelected.get();
    if (current?.value === value && current?.label === label) return;
    providerSelected.set({ value, label });
  });

  function onTabsKeydown(event: KeyboardEvent) {
    const order = MODEL_FORM_TABS.map((item) => item.id);
    const current = order.indexOf(tab);
    let next = current;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % order.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + order.length) % order.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = order.length - 1;
    else return;
    event.preventDefault();
    const id = order[next];
    tab = id;
    queueMicrotask(() => document.getElementById(`model-form-tab-${id}`)?.focus());
  }
</script>

<div class="model-form">
  <div class="model-form-head">
    <div class="field">
      <span class="field-label" use:melt={$providerLabel}>{$t('settings.models.provider')}</span>
      <button
        type="button"
        class="select-trigger"
        use:melt={$providerTrigger}
        onkeydowncapture={(e) => ignoreSelectTypeaheadWhenClosed(e, $providerOpen)}
      >
        <span class="select-value">{$providerSelectedLabel || PROVIDERS[model.provider].label}</span>
        <span class="select-chevron" aria-hidden="true"><ChevronDown size={16} /></span>
      </button>
      {#if $providerOpen}
        <div class="select-menu" use:melt={$providerMenu}>
          {#each providerOptions as opt (opt.value)}
            <div
              class="select-option"
              use:melt={$providerOption({ value: opt.value, label: opt.label })}
            >
              <span>{opt.label}</span>
              {#if $providerIsSelected(opt.value)}
                <Check size={14} aria-hidden="true" />
              {/if}
            </div>
          {/each}
        </div>
      {/if}
      <p class="hint">{$t('settings.models.provider.hint')}</p>
    </div>

    <div class="field">
      <label for="name">{$t('settings.common.name')}</label>
      <input id="name" bind:value={model.name} placeholder={$t('settings.models.name.placeholder')} />
      <p class="hint">{$t('settings.models.name.hint')}</p>
    </div>
  </div>

  <div
    class="model-form-tabs"
    role="tablist"
    aria-label={$t('settings.models.form.tabs')}
    tabindex="-1"
    onkeydown={onTabsKeydown}
  >
    {#each MODEL_FORM_TABS as item (item.id)}
      {@const count = modelFormTabBadge(item.id, model)}
      <button
        type="button"
        class="model-form-tab"
        role="tab"
        id="model-form-tab-{item.id}"
        aria-selected={tab === item.id}
        aria-controls="model-form-panel-{item.id}"
        tabindex={tab === item.id ? 0 : -1}
        onclick={() => (tab = item.id)}
      >
        {$t(item.label)}
        {#if count > 0}
          <span class="tab-badge">{count}</span>
        {/if}
      </button>
    {/each}
  </div>

  <div
    id="model-form-panel-main"
    role="tabpanel"
    class="model-form-panel"
    aria-labelledby="model-form-tab-main"
    hidden={tab !== 'main'}
  >
    <ProviderConnectionFields
      bind:model
      {catalog}
      bind:catalogOpen
      bind:catalogFilter
      {filteredCatalog}
      {loadingModels}
      {testing}
      {onModelIdInput}
      {onApplyCatalogPick}
      {onLoadModels}
      onOpenNetwork={() => (tab = 'network')}
    />
  </div>

  <div
    id="model-form-panel-capabilities"
    role="tabpanel"
    class="model-form-panel"
    aria-labelledby="model-form-tab-capabilities"
    hidden={tab !== 'capabilities'}
  >
    <ProviderCapabilitiesFields bind:model {onSetLimit} />
  </div>

  <div
    id="model-form-panel-network"
    role="tabpanel"
    class="model-form-panel"
    aria-labelledby="model-form-tab-network"
    hidden={tab !== 'network'}
  >
    <ProviderNetworkFields bind:model />
  </div>

  <div
    id="model-form-panel-security"
    role="tabpanel"
    class="model-form-panel"
    aria-labelledby="model-form-tab-security"
    hidden={tab !== 'security'}
  >
    <ProviderSecurityFields bind:model />
  </div>

  <footer class="model-form-footer">
    <button
      class="btn btn-ghost"
      type="button"
      disabled={testing || loadingModels}
      onclick={() => void onTest()}
    >
      {testing ? $t('settings.common.checking') : $t('settings.common.check')}
    </button>
    <p class="model-form-status" class:error={statusIsError} role="status">{status}</p>
    <div class="model-form-actions">
      <button class="btn btn-ghost" type="button" onclick={onCancel}>{$t('settings.common.cancel')}</button>
      <button class="btn" type="button" onclick={onSave}>{$t('settings.common.save')}</button>
    </div>
  </footer>
</div>

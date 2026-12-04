<script lang="ts">
  import { RefreshCw } from 'lucide-svelte';
  import type { ProviderModelInfo } from '../../../lib/llm/client';
  import { intlLocale, locale, t } from '../../../lib/i18n';
  import './provider-form.css';

  function formatContext(tokens: number): string {
    if (tokens >= 1000 && tokens % 1000 === 0) return $t('settings.models.contextK', { n: tokens / 1000 });
    return $t('settings.models.contextTokens', { n: tokens.toLocaleString(intlLocale($locale)) });
  }

  function catalogSecondary(info: ProviderModelInfo): string {
    const parts: string[] = [];
    if (info.name && info.name !== info.id) parts.push(info.name);
    if (info.contextLength && info.contextLength > 0) parts.push(formatContext(info.contextLength));
    return parts.join(' · ');
  }

  let {
    modelId,
    placeholder = 'gpt-4o',
    catalog,
    catalogOpen = $bindable(false),
    catalogFilter = $bindable(''),
    filteredCatalog,
    loadingModels = false,
    testing = false,
    onModelIdInput,
    onApplyCatalogPick,
    onLoadModels,
    hint,
  }: {
    modelId: string;
    placeholder?: string;
    catalog: ProviderModelInfo[];
    catalogOpen?: boolean;
    catalogFilter?: string;
    filteredCatalog: ProviderModelInfo[];
    loadingModels?: boolean;
    testing?: boolean;
    onModelIdInput: (value: string) => void;
    onApplyCatalogPick: (modelId: string) => void;
    onLoadModels: () => void;
    hint?: string;
  } = $props();

  const catalogHint = $derived(hint ?? $t('settings.models.catalog.hint'));
</script>

<div class="field">
  <label for="mid">{$t('settings.models.modelId')}</label>
  <div class="mid-row">
    <div class="combo">
      <input
        id="mid"
        value={modelId}
        {placeholder}
        autocomplete="off"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        writingsuggestions="false"
        role="combobox"
        aria-expanded={catalogOpen}
        aria-controls="provider-model-list"
        aria-autocomplete="list"
        oninput={(e) => onModelIdInput((e.currentTarget as HTMLInputElement).value)}
        onfocus={() => {
          if (catalog.length) {
            catalogFilter = '';
            catalogOpen = true;
          }
        }}
        onblur={() => {
          catalogOpen = false;
        }}
        onkeydown={(e) => {
          if (e.key === 'Escape') catalogOpen = false;
          if (e.key === 'ArrowDown' && catalog.length) {
            e.preventDefault();
            catalogFilter = '';
            catalogOpen = true;
          }
        }}
      />
      {#if catalogOpen && catalog.length}
        <ul
          id="provider-model-list"
          class="combo-list"
          role="listbox"
          onmousedown={(e) => e.preventDefault()}
        >
          {#each filteredCatalog as m (m.id)}
            {@const secondary = catalogSecondary(m)}
            <li role="option" aria-selected={m.id === modelId}>
              <button
                type="button"
                class="combo-option"
                class:active={m.id === modelId}
                onclick={() => onApplyCatalogPick(m.id)}
              >
                <span class="combo-id">{m.id}</span>
                {#if secondary}
                  <span class="combo-name">{secondary}</span>
                {/if}
              </button>
            </li>
          {:else}
            <li class="combo-empty">{$t('settings.models.catalog.noMatch')}</li>
          {/each}
          {#if catalogFilter.trim() && filteredCatalog.length >= 80}
            <li class="combo-empty">{$t('settings.models.catalog.truncated')}</li>
          {/if}
        </ul>
      {/if}
    </div>
    <button
      class="btn btn-ghost btn-sm catalog-load"
      type="button"
      disabled={loadingModels || testing}
      aria-busy={loadingModels}
      onclick={() => void onLoadModels()}
    >
      <RefreshCw size={14} class={loadingModels ? 'spin' : undefined} />
      {loadingModels ? $t('settings.common.loading') : $t('settings.models.catalog.load')}
    </button>
  </div>
  <p class="hint">{catalogHint}</p>
</div>

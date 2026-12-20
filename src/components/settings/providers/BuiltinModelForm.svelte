<script lang="ts">
  import { normalizeReplyLanguage, type LlmModel, type ReplyLanguage } from '../../../lib/types';
  import { t } from '../../../lib/i18n';
  import SettingsSelect from '../../SettingsSelect.svelte';
  import ProviderSecurityFields from './ProviderSecurityFields.svelte';
  import { BUILTIN_MODEL_FORM_TABS, modelFormTabBadge } from './provider-meta';
  import './provider-form.css';

  let {
    model = $bindable(),
    tab = $bindable('main' as 'main' | 'security'),
    onSave,
    onCancel,
  }: {
    model: LlmModel;
    tab?: 'main' | 'security';
    onSave: () => void;
    onCancel: () => void;
  } = $props();

  function onTabsKeydown(event: KeyboardEvent) {
    const order = BUILTIN_MODEL_FORM_TABS.map((item) => item.id);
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
    queueMicrotask(() => document.getElementById(`builtin-form-tab-${id}`)?.focus());
  }
</script>

<div class="model-form">
  <div
    class="model-form-tabs"
    role="tablist"
    aria-label={$t('settings.models.form.tabs')}
    tabindex="-1"
    onkeydown={onTabsKeydown}
  >
    {#each BUILTIN_MODEL_FORM_TABS as item (item.id)}
      {@const count = item.id === 'security' ? modelFormTabBadge('security', model) : 0}
      <button
        type="button"
        class="model-form-tab"
        role="tab"
        id="builtin-form-tab-{item.id}"
        aria-selected={tab === item.id}
        aria-controls="builtin-form-panel-{item.id}"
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
    id="builtin-form-panel-main"
    role="tabpanel"
    class="model-form-panel"
    aria-labelledby="builtin-form-tab-main"
    hidden={tab !== 'main'}
  >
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
  </div>

  <div
    id="builtin-form-panel-security"
    role="tabpanel"
    class="model-form-panel"
    aria-labelledby="builtin-form-tab-security"
    hidden={tab !== 'security'}
  >
    <ProviderSecurityFields bind:model />
  </div>

  <footer class="model-form-footer">
    <div class="model-form-actions">
      <button class="btn btn-ghost" type="button" onclick={onCancel}>{$t('settings.common.cancel')}</button>
      <button class="btn" type="button" onclick={onSave}>{$t('settings.common.save')}</button>
    </div>
  </footer>
</div>

<script lang="ts">
  import type { LlmModel } from '../../../lib/types';
  import ContextWindowField from './ContextWindowField.svelte';
  import EmbeddingRoleFields from './EmbeddingRoleFields.svelte';
  import FileEditModeField from './FileEditModeField.svelte';
  import FimSupportField from './FimSupportField.svelte';
  import ImageSupportField from './ImageSupportField.svelte';
  import { t } from '../../../lib/i18n';
  import { providerFormMeta } from './provider-meta';
  import './provider-form.css';

  let {
    model = $bindable(),
    onSetLimit,
  }: {
    model: LlmModel;
    onSetLimit: (
      key: 'agentStepLimit' | 'nudgeLimit',
      raw: string,
      min: number,
      max: number,
      fallback: number,
    ) => void;
  } = $props();

  const meta = $derived(providerFormMeta(model.provider));
</script>

<section class="form-section">
  <h3 class="form-section-title">{$t('settings.models.capabilities.title')}</h3>
  <div class="pair-row">
    <ContextWindowField bind:model />
    <FileEditModeField bind:model />
  </div>
  <div class="cap-grid">
    <ImageSupportField bind:model />
    {#if meta.supportsRoles}
      <EmbeddingRoleFields bind:model />
      <FimSupportField bind:model />
    {/if}
  </div>
</section>

<section class="form-section">
  <h3 class="form-section-title">{$t('settings.models.agent.title')}</h3>
  <div class="agent-row">
    <label class="field">
      <span class="field-label">{$t('settings.models.stepLimit')}</span>
      <input
        type="number"
        min="1"
        max="100"
        step="1"
        value={model.agentStepLimit ?? 12}
        oninput={(e) =>
          onSetLimit('agentStepLimit', (e.currentTarget as HTMLInputElement).value, 1, 100, 12)}
      />
    </label>
    <label class="field">
      <span class="field-label">{$t('settings.models.retries')}</span>
      <input
        type="number"
        min="0"
        max="20"
        step="1"
        value={model.nudgeLimit ?? 2}
        oninput={(e) => onSetLimit('nudgeLimit', (e.currentTarget as HTMLInputElement).value, 0, 20, 2)}
      />
    </label>
  </div>
</section>

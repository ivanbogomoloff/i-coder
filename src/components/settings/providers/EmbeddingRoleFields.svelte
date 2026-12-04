<script lang="ts">
  import type { LlmModel } from '../../../lib/types';
  import { t } from '../../../lib/i18n';
  import './provider-form.css';

  let { model = $bindable() }: { model: LlmModel } = $props();
</script>

<div class="role-cards">
  <label class="cap-card" class:on={model.embedding === true}>
    <input
      type="checkbox"
      checked={model.embedding === true}
      onchange={(e) => {
        model = { ...model, embedding: (e.currentTarget as HTMLInputElement).checked };
      }}
    />
    <span>
      <span class="cap-card-title">Embedding</span>
      <span class="cap-card-hint">
        {$t('settings.models.embeddingRole.hint')}
      </span>
    </span>
  </label>
  <label class="cap-card" class:on={model.reranker === true}>
    <input
      type="checkbox"
      checked={model.reranker === true}
      onchange={(e) => {
        model = { ...model, reranker: (e.currentTarget as HTMLInputElement).checked };
      }}
    />
    <span>
      <span class="cap-card-title">Reranker</span>
      <span class="cap-card-hint">{$t('settings.models.rerankerRole.hint')}</span>
    </span>
  </label>
</div>

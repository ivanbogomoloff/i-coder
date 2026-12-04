<script lang="ts">
  import type { LlmModel } from '../../../lib/types';
  import { t } from '../../../lib/i18n';
  import './provider-form.css';

  let { model = $bindable() }: { model: LlmModel } = $props();
</script>

<div class="field">
  <label for="ctx">{$t('settings.models.contextWindow')}</label>
  <input
    id="ctx"
    type="number"
    min="1"
    step="1000"
    placeholder="128000"
    value={model.contextWindow ?? ''}
    oninput={(e) => {
      const raw = (e.currentTarget as HTMLInputElement).value;
      model = {
        ...model,
        contextWindow: raw === '' ? null : Number(raw),
      };
    }}
  />
  <p class="hint">{$t('settings.models.contextWindow.hint')}</p>
</div>

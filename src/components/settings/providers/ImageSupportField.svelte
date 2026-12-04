<script lang="ts">
  import type { LlmModel } from '../../../lib/types';
  import { t } from '../../../lib/i18n';
  import './provider-form.css';

  let { model = $bindable() }: { model: LlmModel } = $props();

  const on = $derived(model.imageSupport === true);
</script>

<label class="cap-card" class:on>
  <input
    type="checkbox"
    checked={on}
    onchange={(e) => {
      model = {
        ...model,
        imageSupport: (e.currentTarget as HTMLInputElement).checked,
      };
    }}
  />
  <span>
    <span class="cap-card-title">{$t('settings.models.image.title')}</span>
    <span class="cap-card-hint">{$t('settings.models.image.hint')}</span>
  </span>
</label>

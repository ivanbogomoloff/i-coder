<script lang="ts">
  import type { FileEditMode, LlmModel } from '../../../lib/types';
  import { t } from '../../../lib/i18n';
  import './provider-form.css';

  let { model = $bindable() }: { model: LlmModel } = $props();

  function onChange(event: Event) {
    const value = (event.currentTarget as HTMLSelectElement).value as FileEditMode;
    const next = { ...model };
    if (value === 'line-patches') next.fileEditMode = 'line-patches';
    else delete next.fileEditMode;
    model = next;
  }
</script>

<div class="field">
  <label for="file-edit-mode">{$t('settings.models.fileEdit')}</label>
  <select id="file-edit-mode" value={model.fileEditMode === 'line-patches' ? 'line-patches' : 'search-replace'} onchange={onChange}>
    <option value="search-replace">SEARCH/REPLACE</option>
    <option value="line-patches">Line-Based Patches</option>
  </select>
  <p class="hint">
    {$t('settings.models.fileEdit.hint')}
  </p>
</div>

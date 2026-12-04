<script lang="ts">
  import { models } from '../lib/stores/app';
  import { productFeatures } from '../lib/product/features';
  import { currentProjectKey } from '../lib/stores/project-history';
  import { autocompletePrefs, saveAutocompletePrefs } from '../lib/editor/ai-complete-prefs';
  import SettingsSelect from './SettingsSelect.svelte';
  import { t } from '../lib/i18n';

  const options = $derived([
    { id: '', label: $t('settings.autocomplete.none') },
    ...$models.map((model) => ({ id: model.id, label: model.name })),
  ]);

  async function change(id: string) {
    const projectKey = currentProjectKey();
    if (!projectKey) return;
    await saveAutocompletePrefs(projectKey, { modelId: id || null });
  }
</script>

<SettingsSelect
  label={$t('settings.autocomplete.model')}
  value={$autocompletePrefs.modelId ?? ''}
  {options}
  hint={$productFeatures.icoderModels
    ? $t('settings.autocomplete.hint.icoder')
    : $t('settings.autocomplete.hint')}
  onChange={(id) => void change(id)}
/>

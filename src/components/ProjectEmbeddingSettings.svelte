<script lang="ts">
  import { models } from '../lib/stores/app';
  import { authState } from '../lib/stores/auth';
  import { currentProjectKey } from '../lib/stores/project-history';
  import { downloadBytes } from '../lib/cloud/archive';
  import { embeddingPrefs, type TriState } from '../lib/embedding/prefs';
  import { eligibleModelsForRole, resolveRoleModel } from '../lib/embedding/embed-api';
  import {
    embeddingChunkCountStore,
    exportIndexBlob,
    importIndexBlob,
    projectIndexLabel,
    rebuildProjectIndex,
    updateProjectEmbedding,
  } from '../lib/embedding/service';
  import SettingsSelect from './SettingsSelect.svelte';
  import EmbeddingFolderTree from './EmbeddingFolderTree.svelte';
  import EmbeddingProgressBar from './EmbeddingProgressBar.svelte';
  import { t, tr } from '../lib/i18n';

  const options = $derived<{ id: TriState; label: string }[]>([
    { id: 'yes', label: $t('settings.common.yes') },
    { id: 'no', label: $t('settings.common.no') },
  ]);

  let status = $state('');
  let error = $state('');
  let busy = $state(false);

  /** Models offered per role: i-coder Lite/Pro (always) and BYOK models with the role's checkbox. */
  const embeddingOptions = $derived(
    eligibleModelsForRole('embedding', $models).map((model) => ({ id: model.id, label: model.name })),
  );
  const rerankerOptions = $derived(
    eligibleModelsForRole('reranker', $models).map((model) => ({ id: model.id, label: model.name })),
  );

  /** The model that is actually used now; null when no default applies (empty balance, no BYOK checkbox). */
  const embeddingCurrent = $derived(resolveRoleModel('embedding', $embeddingPrefs, $models, $authState.usage));
  const rerankerCurrent = $derived(resolveRoleModel('reranker', $embeddingPrefs, $models, $authState.usage));

  /** Without a current model the select shows a placeholder, so no other model looks selected. */
  const embeddingSelectOptions = $derived(
    embeddingCurrent ? embeddingOptions : [{ id: '', label: $t('settings.embedding.noModel') }, ...embeddingOptions],
  );
  const rerankerSelectOptions = $derived(
    rerankerCurrent ? rerankerOptions : [{ id: '', label: $t('settings.embedding.noModel') }, ...rerankerOptions],
  );

  async function change(field: 'embedding' | 'reranker', value: TriState) {
    const projectKey = currentProjectKey();
    error = '';
    status = '';
    if (!projectKey) {
      error = tr('settings.common.openProjectFirst');
      return;
    }
    await updateProjectEmbedding(projectKey, { [field]: value });
  }

  async function changeModel(field: 'embeddingModelId' | 'rerankerModelId', id: string) {
    if (!id) return;
    const projectKey = currentProjectKey();
    error = '';
    status = '';
    if (!projectKey) {
      error = tr('settings.common.openProjectFirst');
      return;
    }
    if (
      field === 'embeddingModelId' &&
      $embeddingChunkCountStore > 0 &&
      !confirm(
        tr('settings.embedding.confirmChange'),
      )
    ) {
      return;
    }
    try {
      await updateProjectEmbedding(projectKey, { [field]: id });
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function onExport() {
    error = '';
    status = '';
    busy = true;
    try {
      const bytes = await exportIndexBlob();
      if (!bytes) {
        error = tr('settings.embedding.empty');
        return;
      }
      downloadBytes(`${projectIndexLabel()}.icoder-index`, bytes, 'application/octet-stream');
      status = tr('settings.embedding.saved');
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }

  async function onRebuild() {
    error = '';
    status = '';
    if (!currentProjectKey()) {
      error = tr('settings.common.openProjectFirst');
      return;
    }
    if (!confirm(tr('settings.embedding.confirmRebuild'))) return;
    busy = true;
    try {
      await rebuildProjectIndex();
      status = tr('settings.embedding.started');
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }

  async function onImport(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if ($embeddingChunkCountStore > 0 && !confirm(tr('settings.embedding.confirmReplace'))) return;
    error = '';
    status = '';
    busy = true;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await importIndexBlob(bytes);
      status = tr('settings.embedding.imported');
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }
</script>

<SettingsSelect
  label={$t('settings.embedding.allow')}
  value={$embeddingPrefs.embedding}
  {options}
  onChange={(id) => void change('embedding', id)}
/>
<SettingsSelect
  label={$t('settings.embedding.model')}
  value={embeddingCurrent?.id ?? ''}
  options={embeddingSelectOptions}
  hint={$t('settings.embedding.model.hint')}
  onChange={(id) => void changeModel('embeddingModelId', id)}
/>
<p class="hint warn">
  {$t('settings.embedding.model.warn')}
</p>
<SettingsSelect
  label={$t('settings.embedding.reranker')}
  value={$embeddingPrefs.reranker}
  {options}
  onChange={(id) => void change('reranker', id)}
/>
<SettingsSelect
  label={$t('settings.embedding.rerankerModel')}
  value={rerankerCurrent?.id ?? ''}
  options={rerankerSelectOptions}
  hint={$t('settings.embedding.reranker.hint')}
  onChange={(id) => void changeModel('rerankerModelId', id)}
/>
{#if $embeddingPrefs.embedding === 'yes'}
  <div class="row">
    <button class="btn btn-sm" type="button" disabled={busy || $embeddingChunkCountStore === 0} onclick={() => void onExport()}>
      {$t('settings.common.export')}
    </button>
    <label class="import">
      {$t('settings.common.import')}
      <input type="file" accept=".icoder-index,application/octet-stream" onchange={(e) => void onImport(e)} />
    </label>
    <button class="btn btn-sm" type="button" disabled={busy} onclick={() => void onRebuild()}>
      {$t('settings.embedding.reindex')}
    </button>
    <span class="hint">{$t('settings.embedding.chunks', { count: $embeddingChunkCountStore })}</span>
  </div>
  <p class="hint tip">
    {$t('settings.embedding.importTip.before')}<code>.icoder-index</code>{$t('settings.embedding.importTip.after')}
  </p>
{/if}
{#if status}<p class="ok">{status}</p>{/if}
{#if error}<p class="err">{error}</p>{/if}
<div class="progress-block">
  <EmbeddingProgressBar off={$embeddingPrefs.embedding !== 'yes'} />
</div>
<h4 class="section-title">{$t('settings.embedding.folders')}</h4>
<EmbeddingFolderTree />

<style>
  .row {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    margin: 0.75rem 0;
  }
  .import {
    position: relative;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 0.35rem 0.7rem;
    cursor: pointer;
  }
  .import input {
    position: absolute;
    inset: 0;
    opacity: 0;
    cursor: pointer;
  }
  .hint { color: var(--muted); font-size: 0.85rem; }
  .hint.warn { color: var(--fg); margin: -0.25rem 0 0.5rem; }
  .hint.tip { margin: 0 0 0.5rem; }
  .section-title { margin: 1rem 0 0; font-size: 0.95rem; font-weight: 600; }
  .progress-block { margin: 0.75rem 0 0; }
  .ok { color: var(--fg); }
  .err { color: var(--danger, #c44); }
</style>

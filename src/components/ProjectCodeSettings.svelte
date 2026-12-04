<script lang="ts">
  import { editorPrefs, saveEditorPrefs } from '../lib/editor/editor-prefs';
  import { normalizeTabSize, type IndentType } from '../lib/editor/indent';
  import { currentProjectKey } from '../lib/stores/project-history';
  import SettingsSelect from './SettingsSelect.svelte';
  import { t } from '../lib/i18n';

  const projectKey = currentProjectKey();

  async function patch(next: Parameters<typeof saveEditorPrefs>[1]) {
    if (!projectKey) return;
    await saveEditorPrefs(projectKey, next);
  }
</script>

<section class="project-code">
  <h3 class="project-code-title">{$t('settings.project.section.code')}</h3>

  {#if !projectKey}
    <p class="hint">{$t('settings.code.open')}</p>
  {:else}
    <SettingsSelect
      label={$t('settings.code.indent')}
      value={$editorPrefs.indentType}
      options={[
        { id: 'spaces', label: $t('settings.code.spaces') },
        { id: 'tabs', label: $t('settings.code.tabs') },
      ]}
      hint={$t('settings.code.indent.hint')}
      onChange={(id: IndentType) => void patch({ indentType: id })}
    />
    <label class="field">
      <span>{$t('settings.code.tabSize')}</span>
      <input
        type="number"
        min="1"
        max="8"
        step="1"
        value={$editorPrefs.tabSize}
        oninput={(e) => {
          void patch({ tabSize: normalizeTabSize((e.currentTarget as HTMLInputElement).value) });
        }}
      />
      <span class="hint">
        {$editorPrefs.indentType === 'spaces'
          ? $t('settings.code.tabSize.spaces')
          : $t('settings.code.tabSize.tabs')}
      </span>
    </label>
    <label class="check-row">
      <input
        type="checkbox"
        checked={$editorPrefs.gitGutter}
        onchange={(e) => void patch({ gitGutter: (e.currentTarget as HTMLInputElement).checked })}
      />
      <span>
        <span class="check-label">{$t('settings.code.git')}</span>
        <span class="hint">{$t('settings.code.git.hint')}</span>
      </span>
    </label>
  {/if}
</section>

<style>
  .project-code-title {
    margin: 0 0 0.75rem;
    font-size: 0.95rem;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    max-width: 16rem;
    margin: 0.85rem 0;
    font-size: 0.9rem;
  }

  .field input {
    width: 5rem;
    padding: 0.35rem 0.45rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
  }

  .check-row {
    display: flex;
    gap: 0.6rem;
    align-items: flex-start;
    cursor: pointer;
    max-width: 36rem;
  }

  .check-label {
    display: block;
    font-size: 0.9rem;
    font-weight: 500;
  }

  .hint {
    display: block;
    margin-top: 0.25rem;
    font-size: 0.75rem;
    color: var(--fg-muted);
    line-height: 1.4;
  }
</style>

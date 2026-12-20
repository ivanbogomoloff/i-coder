<script lang="ts">
  import type { LlmModel, ModelSecurity } from '../../../lib/types';
  import { t } from '../../../lib/i18n';
  import './provider-form.css';

  let { model = $bindable() }: { model: LlmModel } = $props();

  const security = $derived(model.security ?? {});

  function patch(next: Partial<ModelSecurity>) {
    model = { ...model, security: { ...security, ...next } };
  }
</script>

<section class="form-section">
  <h3 class="form-section-title">{$t('settings.models.security.terminal')}</h3>

  <label class="check-row">
    <input
      type="checkbox"
      checked={security.confineToProject === true}
      onchange={(e) => patch({ confineToProject: (e.currentTarget as HTMLInputElement).checked })}
    />
    <span>
      <span class="check-label">{$t('settings.models.security.confine')}</span>
      <span class="hint">{$t('settings.models.security.confine.hint')}</span>
    </span>
  </label>

  <label class="check-row">
    <input
      type="checkbox"
      checked={security.denyPaths === true}
      onchange={(e) => patch({ denyPaths: (e.currentTarget as HTMLInputElement).checked })}
    />
    <span>
      <span class="check-label">{$t('settings.models.security.denyPaths')}</span>
      <span class="hint">{$t('settings.models.security.denyPaths.hint')}</span>
    </span>
  </label>
  {#if security.denyPaths}
    <label class="field security-list">
      <textarea
        rows="5"
        spellcheck="false"
        value={security.denyPathGlobs ?? ''}
        placeholder={$t('settings.models.security.denyPaths.placeholder')}
        oninput={(e) => patch({ denyPathGlobs: (e.currentTarget as HTMLTextAreaElement).value })}
      ></textarea>
    </label>
  {/if}

  <label class="check-row">
    <input
      type="checkbox"
      checked={security.denyPrograms === true}
      onchange={(e) => patch({ denyPrograms: (e.currentTarget as HTMLInputElement).checked })}
    />
    <span>
      <span class="check-label">{$t('settings.models.security.denyPrograms')}</span>
      <span class="hint">{$t('settings.models.security.denyPrograms.hint')}</span>
    </span>
  </label>
  {#if security.denyPrograms}
    <label class="field security-list">
      <textarea
        rows="4"
        spellcheck="false"
        value={security.denyProgramsList ?? ''}
        placeholder={$t('settings.models.security.denyPrograms.placeholder')}
        oninput={(e) => patch({ denyProgramsList: (e.currentTarget as HTMLTextAreaElement).value })}
      ></textarea>
    </label>
  {/if}

  <label class="check-row">
    <input
      type="checkbox"
      checked={security.denyUrls === true}
      onchange={(e) => patch({ denyUrls: (e.currentTarget as HTMLInputElement).checked })}
    />
    <span>
      <span class="check-label">{$t('settings.models.security.denyUrls')}</span>
      <span class="hint">{$t('settings.models.security.denyUrls.hint')}</span>
    </span>
  </label>
  {#if security.denyUrls}
    <label class="field security-list">
      <textarea
        rows="4"
        spellcheck="false"
        value={security.denyUrlGlobs ?? ''}
        placeholder={$t('settings.models.security.denyUrls.placeholder')}
        oninput={(e) => patch({ denyUrlGlobs: (e.currentTarget as HTMLTextAreaElement).value })}
      ></textarea>
    </label>
  {/if}
</section>

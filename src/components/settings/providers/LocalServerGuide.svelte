<script lang="ts">
  import { t } from '../../../lib/i18n';
  import type { LocalGuideKind } from './provider-meta';

  let { kind }: { kind: LocalGuideKind } = $props();
</script>

{#if kind === 'codex'}
  <div class="alert-warn" role="note">
    <span>⚠️</span>
    <div>
      <strong>{$t('settings.models.local.codex.title')}</strong>
      {$t('settings.models.local.browser')}
      <ol class="yandex-steps">
        <li>{$t('settings.models.local.codex.step1')}</li>
        <li>{$t('settings.models.local.codex.step2')}</li>
        <li>{$t('settings.models.local.codex.step3')}</li>
      </ol>
    </div>
  </div>
{:else if kind === 'ollama'}
  <div class="alert-warn" role="note">
    <span>⚠️</span>
    <div>
      <strong>{$t('settings.models.local.ollama.title')}</strong>
      {$t('settings.models.local.browser')}
      <ol class="yandex-steps">
        <li>{$t('settings.models.local.ollama.step1')}</li>
        <li>
          {$t('settings.models.local.cert')}<a href="https://github.com/FiloSottile/mkcert" target="_blank" rel="noopener noreferrer">mkcert</a>.
        </li>
        <li>{$t('settings.models.local.trust')}</li>
        <li>{$t('settings.models.local.restart')}</li>
        <li>{$t('settings.models.local.ollama.step5')}</li>
      </ol>
    </div>
  </div>
{:else}
  <div class="alert-warn" role="note">
    <span>⚠️</span>
    <div>
      <strong>{$t('settings.models.local.llama.title')}</strong>
      {$t('settings.models.local.browser')}
      <ol class="yandex-steps">
        <li>{$t('settings.models.local.llama.step1')}</li>
        <li>{$t('settings.models.local.llama.step2')}</li>
        <li>
          {$t('settings.models.local.cert')}<a href="https://github.com/FiloSottile/mkcert" target="_blank" rel="noopener noreferrer">mkcert</a>.
        </li>
        <li>{$t('settings.models.local.trust')}</li>
        <li>{$t('settings.models.local.restart')}</li>
        <li>{$t('settings.models.local.llama.step6')}</li>
      </ol>
    </div>
  </div>
{/if}
